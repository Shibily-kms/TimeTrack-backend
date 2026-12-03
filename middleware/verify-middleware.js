const { createPublicKey } = require('crypto')
const jwt = require('jsonwebtoken')
const { default: axios } = require('axios')
const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const StaffModel = require('../models/staff-model')
const StaffAccountModel = require('../models/staff-account')
const DeviceLogModel = require('../models/device-logs')
const { errorResponse } = require('../helpers/response-helper')

let jwksCache = {
    keysByKid: new Map(),
    defaultPem: null,
    expiresAt: 0
}

const getStaticPublicKeyPem = () => {
    if (process.env.CENTRAL_AUTH_PUBLIC_KEY_PEM) {
        return process.env.CENTRAL_AUTH_PUBLIC_KEY_PEM.replace(/\\n/g, '\n')
    }
    if (process.env.CENTRAL_AUTH_PUBLIC_KEY_BASE64) {
        return Buffer.from(process.env.CENTRAL_AUTH_PUBLIC_KEY_BASE64.trim(), 'base64').toString('utf8')
    }
    return null
}

const resolveRs256PublicKey = async (kid) => {
    const staticPem = getStaticPublicKeyPem()
    if (staticPem) {
        return staticPem
    }

    const baseUrl = (process.env.CENTRAL_AUTH_BASE_URL || 'http://localhost:8010').replace(/\/$/, '')
    const jwksUri = process.env.CENTRAL_AUTH_JWKS_URI || `${baseUrl}/.well-known/jwks.json`
    const now = Date.now()

    if (jwksCache.expiresAt <= now || (kid && !jwksCache.keysByKid.has(kid))) {
        const response = await axios.get(jwksUri, {
            headers: { Accept: 'application/json' },
            timeout: 5000
        })

        const nextMap = new Map()
        let firstPem = null

        for (const jwk of response?.data?.keys || []) {
            if (jwk.kty === 'RSA') {
                const pem = createPublicKey({ key: jwk, format: 'jwk' })
                    .export({ type: 'spki', format: 'pem' })
                    .toString()
                if (jwk.kid) nextMap.set(jwk.kid, pem)
                if (!firstPem) firstPem = pem
            }
        }

        jwksCache = {
            keysByKid: nextMap,
            defaultPem: firstPem,
            expiresAt: now + 5 * 60 * 1000
        }
    }

    return (kid && jwksCache.keysByKid.get(kid)) || jwksCache.defaultPem
}

const verifyToken = async (req, res, next) => {
    try {
        if (!req.headers.authorization || (!req.headers.authorization.startsWith('Bearer') && req.headers.authorization?.length < 20)) {
            return res.status(401).json(errorResponse('Authorization token not provided', 401))
        }

        const token = req.headers.authorization.split(' ')[1];
        const decodedComplete = jwt.decode(token, { complete: true })
        const alg = decodedComplete?.header?.alg
        const migrationMode = process.env.AUTH_MIGRATION_MODE || 'dual'

        // 1. Central Auth RS256 Verification
        if (alg === 'RS256') {
            let publicKeyPem = null
            try {
                publicKeyPem = await resolveRs256PublicKey(decodedComplete?.header?.kid)
            } catch (keyErr) {
                return res.status(401).json(errorResponse('Unable to verify authorization signing key', 401))
            }

            if (!publicKeyPem) {
                return res.status(401).json(errorResponse('Invalid Authorization token', 401))
            }

            const issuer = process.env.CENTRAL_AUTH_ISSUER || 'https://auth.api.alliancewatersolutions.com'
            const allowedAudiences = (process.env.CENTRAL_AUTH_AUDIENCE || 'alliance-apis,timetrack')
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)

            let claims = null
            try {
                claims = jwt.verify(token, publicKeyPem, {
                    algorithms: ['RS256'],
                    issuer,
                    audience: allowedAudiences,
                    clockTolerance: 5
                })
            } catch (err) {
                const msg = err.name === 'TokenExpiredError'
                    ? 'Authorization token is expired'
                    : 'Invalid Authorization token'
                return res.status(401).json(errorResponse(msg, 401))
            }

            const worker_uuid = String(claims.sub)
            const sessionId = String(claims.sid)

            const user = await StaffModel.findOne({
                uuid: worker_uuid,
                delete: { $ne: true }
            }).lean()

            if (!user) {
                return res.status(401).json(errorResponse('Invalid Authorization token', 401))
            }

            req.user = {
                acc_id: String(user._id),
                worker_uuid: user.uuid,
                sid: user.sid || null,
                session_id: sessionId,
                dvc_id: sessionId,
                auth_source: 'central_auth_rs256'
            }
            return next()
        }

        // 2. Legacy HS256 Verification (only active while AUTH_MIGRATION_MODE === 'dual')
        if (migrationMode !== 'rs256_only' && alg === 'HS256' && process.env.ACCESS_TOKEN) {
            let decodedToken = null
            try {
                decodedToken = jwt.verify(token, process.env.ACCESS_TOKEN, {
                    algorithms: ['HS256']
                });
            } catch (err) {
                return res.status(401).json(errorResponse('Authorization token is expired', 401));
            }

            if (!decodedToken) {
                return res.status(401).json(errorResponse('Invalid Authorization token', 401));
            }

            if (Date.now() >= decodedToken.exp * 1000) {
                return res.status(401).json(errorResponse('Authorization token is expired', 401));
            }

            const dvc_id = decodedToken.dvcId
            const acc_id = decodedToken.accId
            const worker_uuid = decodedToken.workerUuid
            const user = await StaffModel.findOne({ uuid: worker_uuid, delete: { $ne: true } }).lean()
            const device = await DeviceLogModel.findOne({ dvc_id }).lean()

            if (!user || device?.terminated) {
                return res.status(401).json(errorResponse('Invalid Authorization token', 401));
            } else if (!device) {
                return res.status(403).json(errorResponse('Invalid Authorization token', 403));
            }

            await DeviceLogModel.updateOne({ dvc_id }, { $set: { last_active: new Date() } })

            req.user = {
                acc_id: acc_id || String(user._id),
                sid: user.sid || null,
                dvc_id: dvc_id,
                worker_uuid: worker_uuid,
                auth_source: 'legacy_hs256'
            };
            return next();
        }

        return res.status(401).json(errorResponse('Invalid Authorization token', 401))
    } catch (error) {
        return next(error)
    }
}

const verifyOrigin = (acCodes = []) => {
    return async (req, res, next) => {
        try {

            if (!acCodes[0] && typeof acCodes !== 'object') {
                throw Error('Access origin code not provided')
            }

            const orConditions = []
            if (req.user?.acc_id && ObjectId.isValid(req.user.acc_id)) {
                orConditions.push({ acc_id: new ObjectId(req.user.acc_id) })
            }
            if (req.user?.worker_uuid) {
                orConditions.push({ worker_uuid: req.user.worker_uuid })
            }

            const accountData = await StaffAccountModel.findOne({
                $or: orConditions,
                dropped_account: { $ne: true }
            }).lean()

            if (!accountData) {
                return res.status(404).json(errorResponse('Invalid User Id', 404));
            }

            if (acCodes.some(key => accountData.allowed_origins?.includes(key))) {
                return next()
            } else {
                return res.status(404).json(errorResponse('Origin access denied ', 404))
            }
        } catch (error) {
            return next(error)
        }
    }
}

module.exports = { verifyToken, verifyOrigin }
