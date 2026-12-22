const { createHmac, randomInt, randomUUID, timingSafeEqual } = require('node:crypto')
const axios = require('axios')
const ContactVerification = require('../models/contact-verification')
const Staff = require('../models/staff-model')
const { successResponse, errorResponse } = require('../helpers/response-helper')
const { normalizeCountryCode } = require('../services/staffServices')
const { sendWhatsappMessage } = require('../services/communication_services')

const { MOBILE_FIELDS, sameNumber } = require('../services/staffContacts')
const centralAuth = require('../services/central_auth_services')
const MAX_ATTEMPTS = 5
const VERIFICATION_FIELDS = { sms: 'verified', whatsapp: 'wa_verified' }

function hashCode(challengeId, otp) {
    const secret = process.env.CONTACT_OTP_SECRET
    if (!secret || secret.length < 32) {
        const error = new Error('Contact verification is unavailable')
        error.statusCode = 503
        throw error
    }
    return createHmac('sha256', secret).update(challengeId + ':' + otp).digest('hex')
}

async function deliverSmsCode(recipient, otp) {
    const { SMS_API_KEY, SMS_SENDER_ID_1, SMS_ENT_ID, SMS_OTP_TEMP } = process.env
    if (!SMS_API_KEY || !SMS_SENDER_ID_1 || !SMS_ENT_ID || !SMS_OTP_TEMP) {
        throw Error('SMS delivery is not configured')
    }
    const { data } = await axios.get('https://www.smsgatewayhub.com/api/mt/SendSMS', {
        timeout: 10000,
        params: {
            APIKey: SMS_API_KEY,
            senderid: SMS_SENDER_ID_1,
            EntityId: SMS_ENT_ID,
            dlttemplateid: SMS_OTP_TEMP,
            channel: 2,
            DCS: 0,
            flashsms: 0,
            route: 'clickhere',
            number: recipient,
            text: `Your OTP for Account authentication is ${otp}. Keep it confidential.-Alliance water solutions -`
        }
    })
    if (data?.ErrorCode != null && !['0', '000'].includes(String(data.ErrorCode))) {
        throw Error('SMS delivery rejected')
    }
}

async function deliverWhatsAppCode(recipient, otp, workerUuid) {
    const response = await sendWhatsappMessage({
        senderPhoneNumberId: process.env.WA_CLOUD_API_PHONE_NUMBER_ID,
        to: {
            phone_number: recipient,
            type: 'EMPLOYEE',
            reference_id: workerUuid || 'CONTACT_VERIFY',
        },
        type: 'template',
        content: { template: {
            name: process.env.WA_AUTH_OTP_TEMPLATE_NAME || 'verify_code_1',
            language: { code: 'en_US' },
            components: [
                { type: 'body', parameters: [{ type: 'text', text: otp }] },
                { type: 'button', sub_type: 'url', index: 0, parameters: [{ type: 'text', text: otp }] }
            ]
        } }
    })
    if (!response) throw Error('WhatsApp delivery rejected')
}

async function registeredPrimaryMatches(workerUuid, contact) {
    const identity = await centralAuth.getWorkerAuthDetails(workerUuid)
    return sameNumber(contact, { country_code: identity?.country_code, number: identity?.mobile_number })
}

async function requestOtp(req, res, next) {
    try {
        const accId = String(req.user.acc_id)
        const { type, channel = 'whatsapp', expected } = req.body || {}
        if (!MOBILE_FIELDS.includes(type) || typeof channel !== 'string' || !Object.hasOwn(VERIFICATION_FIELDS, channel)) {
            return res.status(400).json(errorResponse('Invalid contact type or verification channel', 400))
        }
        const worker = await Staff.findOne({ _id: accId, delete: { $ne: true } }, type).lean()
        if (!worker) return res.status(404).json(errorResponse('Worker account not found', 404))
        const contact = worker[type]
        if (!contact?.number || contact[VERIFICATION_FIELDS[channel]]) {
            return res.status(409).json(errorResponse('Only an existing unverified number can be verified', 409))
        }
        if (expected && !sameNumber(contact, expected)) {
            return res.status(409).json(errorResponse('The number changed. Reload your profile before verifying.', 409))
        }
        if (type === 'primary_number' && !await registeredPrimaryMatches(req.user.worker_uuid, contact)) {
            return res.status(409).json(errorResponse('The registered primary number could not be confirmed', 409))
        }
        const countryCode = normalizeCountryCode(contact.country_code)
        const number = contact.number
        if (!/^[1-9]\d{0,2}$/.test(countryCode) ||
            !/^\d{7,14}$/.test(number) || countryCode.length + number.length > 15) {
            return res.status(400).json(errorResponse('Enter a valid mobile number', 400))
        }
        const now = new Date()
        const otp = String(randomInt(1_000_000)).padStart(6, '0')
        const challengeId = randomUUID()
        const codeHash = hashCode(challengeId, otp)
        const challengeKey = [accId, type, channel].join(':')
        try {
            await ContactVerification.updateOne(
                { _id: challengeKey, resend_at: { $lte: now } },
                { $set: {
                    challenge_id: challengeId, type, channel, country_code: countryCode, number, code_hash: codeHash,
                    attempts: 0, consumed: false, resend_at: new Date(now.getTime() + 90_000),
                    expires_at: new Date(now.getTime() + 600_000)
                } },
                { upsert: true }
            )
        } catch (error) {
            if (error.code !== 11000) throw error
            return res.status(429).json(errorResponse('Please wait before requesting another code', 429))
        }

        try {
            if (channel === 'sms') {
                await deliverSmsCode(countryCode + number, otp)
            } else {
                await deliverWhatsAppCode(countryCode + number, otp, req.user.worker_uuid)
            }
        } catch (error) {
            console.error('[contact-verification] OTP delivery failed:', channel, error?.message)
            await ContactVerification.updateOne(
                { _id: challengeKey, challenge_id: challengeId },
                { $set: { resend_at: now } }
            ).catch(() => {})
            return res.status(502).json(errorResponse('Could not send a verification code. Please try again.', 502))
        }
        return res.status(201).json(successResponse('Verification code sent'))
    } catch (error) {
        return next(error)
    }
}

async function verifyOtp(req, res, next) {
    const accId = String(req.user.acc_id)
    const { type, channel = 'whatsapp', otp } = req.body || {}
    if (!MOBILE_FIELDS.includes(type) || typeof channel !== 'string' || !Object.hasOwn(VERIFICATION_FIELDS, channel) ||
        typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
        return res.status(400).json(errorResponse('Enter a valid six-digit code', 400))
    }

    try {
        const challengeKey = [accId, type, channel].join(':')
        const active = { _id: challengeKey, type, channel, expires_at: { $gt: new Date() }, consumed: false }
        const challenge = await ContactVerification.findOneAndUpdate(
            { ...active, attempts: { $lt: MAX_ATTEMPTS } }, { $inc: { attempts: 1 } }, { new: true }
        ).lean()
        const expected = challenge && hashCode(challenge.challenge_id, otp)
        if (!expected || !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(challenge.code_hash, 'hex'))) {
            return res.status(400).json(errorResponse('Invalid or expired verification code', 400))
        }

        const verificationField = VERIFICATION_FIELDS[channel]
        const verifiedAt = new Date()
        const contact = { country_code: challenge.country_code, number: challenge.number, [verificationField]: verifiedAt }
        if (type === 'primary_number' && !await registeredPrimaryMatches(req.user.worker_uuid, contact)) {
            return res.status(409).json(errorResponse('The registered primary number could not be confirmed', 409))
        }
        const claim = { ...active, challenge_id: challenge.challenge_id }
        const result = await ContactVerification.updateOne(claim, { $set: { consumed: true } })
        if (!result.modifiedCount) return res.status(400).json(errorResponse('Invalid or expired verification code', 400))

        const countryCodes = [contact.country_code, '+' + contact.country_code]
        if (contact.country_code === '91') countryCodes.push(null, '')
        const filter = {
            _id: accId,
            delete: { $ne: true },
            [type + '.country_code']: { $in: countryCodes },
            [type + '.number']: contact.number,
            [type + '.' + verificationField]: null
        }
        try {
            const update = await Staff.updateOne(filter, { $set: { [type + '.' + verificationField]: verifiedAt } })
            if (!update.matchedCount) return res.status(409).json(errorResponse('The number changed or is already verified', 409))
        } catch (error) {
            await ContactVerification.updateOne(
                { _id: challengeKey, challenge_id: challenge.challenge_id }, { $set: { consumed: false } }
            )
            throw error
        }
        return res.status(201).json(successResponse('Contact verified', { contact }))
    } catch (error) {
        return next(error)
    }
}

module.exports = { requestOtp, verifyOtp }
