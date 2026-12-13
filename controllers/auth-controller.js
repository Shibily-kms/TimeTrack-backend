const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const StaffModel = require('../models/staff-model')
const StaffAccountModel = require('../models/staff-account')
const DesignationModel = require('../models/designation_models')
const DeviceLogModel = require('../models/device-logs')
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken')
const geoip = require('geoip-lite');
const { successResponse, errorResponse } = require('../helpers/response-helper')
const { generateAccessToken, generateRefreshToken } = require('../helpers/token-helper');
const { sendOtpToReceiver } = require('./sms-controller')
const { findStaffByPrimaryNumber, findStaffByAccId, normalizeCountryCode } = require('../services/staffServices')
const { deviceIdBuilder } = require('../helpers/id-helper')


const doSignIn = async (req, res, next) => {
    try {
        const { country_code, mobile_number, password } = req.body;

        if (!country_code || !mobile_number || !password) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const cleanCc = normalizeCountryCode(country_code, '91')
        const cleanMobile = String(mobile_number || '').trim().replace(/\D/g, '')

        // Validate Mobile number
        const isUser = await StaffAccountModel.findOne({
            'primary_number.country_code': { $in: [cleanCc, `+${cleanCc}`] },
            'primary_number.number': cleanMobile,
            dropped_account: { $ne: true }
        })

        if (!isUser) {
            return res.status(404).json(errorResponse('Invalid Mobile number', 404))
        }

        if (
            process.env.AUTH_MIGRATION_MODE === 'rs256_only' ||
            isUser._doc.auth_provider === 'CENTRAL_AUTH' ||
            !isUser._doc.text_password
        ) {
            return res.status(403).json(
                errorResponse('Account authentication is managed by Alliance Central Auth', 403)
            )
        }

        // Validate Password
        const passwordCheck = await bcrypt.compare(password, isUser._doc.text_password);

        if (!passwordCheck) {
            return res.status(404).json(errorResponse('Incorrect password', 404))
        }

        // 2A Verify 
        if (isUser._doc.two_step_auth && isUser._doc.two_step_auth.mobile_number
            && isUser._doc.two_step_auth.mobile_number.verified) {

            const twoStepCc = normalizeCountryCode(isUser._doc.two_step_auth.mobile_number.country_code, '91')
            //  Send SMS
            await sendOtpToReceiver(
                isUser._doc.acc_id,
                twoStepCc,
                isUser._doc.two_step_auth.mobile_number.number
            )

            // response
            const mobileNumber = isUser._doc.two_step_auth.mobile_number.number;
            const responseData = {
                authentication: true,
                redirect: true,
                redirect_type: '2A',
                twoA_type: 'mobile_number',
                country_code: twoStepCc,
                mask_number: mobileNumber[0] + '*'.repeat(mobileNumber.length - 4) + mobileNumber.slice(-3),
                acc_id: isUser._doc.acc_id,
            }

            return res.status(201).json(successResponse('Redirect to 2A authentication', responseData))
        }

        const response = { authentication: true, acc_id: isUser._doc.acc_id }

        res.status(201).json(successResponse('Authentication Conditional OK', response))

    } catch (error) {
        next(error)
    }
}

const generateToken = async (req, res, next) => {
    try {

        let { acc_id, dvc_id, new_device } = req.body

        if (!acc_id) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        // Find the device id from token
        if (req.headers.authorization && req.headers.authorization?.startsWith('Bearer') && req.headers.authorization?.length > 20) {

            const token = req.headers.authorization.split(' ')[1];
            let decodedToken = null

            decodedToken = jwt.verify(token, process.env.ACCESS_TOKEN);

            if (decodedToken) {
                dvc_id = decodedToken.dvcId
            }
        }


        // Find device info
        const deviceInfo = await DeviceLogModel.findOne({ dvc_id, staff_id: new ObjectId(acc_id) })

        // Store Device Info
        if (!deviceInfo) {
            const geo = geoip.lookup(new_device?.ip || null);
            dvc_id = deviceIdBuilder();

            const insertObj = {
                staff_id: new ObjectId(acc_id),
                dvc_id,
                acc_type: 'staff',
                os: new_device.os,
                browser: new_device.browser,
                device: new_device.device,
                geo: {
                    country: geo?.country || null,
                    region: geo?.region || null,
                    timezone: geo?.timezone || null,
                    city: geo?.city || null,
                    ll: geo?.ll || null
                },
                device_type: new_device.device_type,
                last_login: new Date(),
                last_active: new Date()
            }

            await DeviceLogModel.create(insertObj)
        } else {
            await DeviceLogModel.updateOne({ dvc_id, staff_id: new ObjectId(acc_id) }, {
                $set: {
                    last_login: new Date(),
                    last_active: new Date(),
                    terminated: null,
                    sign_out: null
                }
            })
        }

        // Collect Login response data
        const staffData = await StaffModel.findOne({ _id: new ObjectId(acc_id) })

        const signInRes = {
            redirect: false,
            acc_id: acc_id,
            designation_id: staffData?._doc?.designation,
            dvc_id: dvc_id,

            // Token Generation
            access_token: generateAccessToken(dvc_id, acc_id, staffData?._doc?.uuid),
            refresh_token: generateRefreshToken(dvc_id, acc_id, staffData?._doc?.uuid)
        }

        res.status(201).json(successResponse('Authentication Token OK', signInRes))

    } catch (error) {
        next(error)
    }
}

const rotateToken = async (req, res, next) => {
    try {
        const { refresh_token } = req.body

        if (!refresh_token) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        let decodedToken = null
        try {
            decodedToken = jwt.verify(refresh_token, process.env.REFRESH_TOKEN);
        } catch (err) {
            return res.status(401).json(errorResponse('Authorization token is expired', 401));
        }

        if (!decodedToken) {
            return res.status(401).json(errorResponse('Invalid Authorization token', 401));
        }

        // Check active user
        const dvc_id = decodedToken.dvcId
        const acc_id = decodedToken.accId
        const user = await StaffModel.findOne({ _id: new ObjectId(acc_id), delete: { $ne: true } }).lean()
        const worker_uuid = user.uuid

        if (!user) {
            return res.status(404).json(errorResponse('Invalid User Id', 404));
        }

        // Update Active Time
        await DeviceLogModel.updateOne({ dvc_id }, { $set: { last_active: new Date() } })

        const access_token = generateAccessToken(dvc_id, acc_id, worker_uuid)

        res.status(201).json(successResponse('Token rotated', { access_token }))

    } catch (error) {
        next(error)
    }
}

const changeTextPassword = async (req, res, next) => {
    try {
        const { current_password, new_password } = req.body
        const acc_id = req.user.acc_id

        if (!current_password || !new_password) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const userData = await findStaffByAccId(new ObjectId(acc_id))
        if (
            !userData ||
            process.env.AUTH_MIGRATION_MODE === 'rs256_only' ||
            userData._doc.auth_provider === 'CENTRAL_AUTH' ||
            !userData._doc.text_password
        ) {
            return res.status(403).json(
                errorResponse('Password changes are managed by Alliance Central Auth (/v1/auth/password/change)', 403)
            )
        }
        const password_check = await bcrypt.compare(current_password, userData._doc.text_password);

        if (!password_check) {
            return res.status(400).json(errorResponse('Incorrect current password', 400))
        }

        const hashedPassword = await bcrypt.hash(new_password, 10);
        await StaffAccountModel.updateOne({ acc_id: new ObjectId(acc_id) }, {
            $set: {
                text_password: hashedPassword,
                last_tp_changed: new Date()
            }
        })

        res.status(201).json(successResponse('Password changed'))

    } catch (error) {
        next(error)
    }
}

const resetTextPassword = async (req, res, next) => {
    try {
        const { country_code, mobile_number, new_password } = req.body

        if (!country_code || !mobile_number || !new_password) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        if (process.env.AUTH_MIGRATION_MODE === 'rs256_only') {
            return res.status(403).json(
                errorResponse('Password resets are managed by Alliance Central Auth (/v1/auth/password/reset)', 403)
            )
        }

        const cleanCc = normalizeCountryCode(country_code, '91')
        const cleanMobile = String(mobile_number || '').trim().replace(/\D/g, '')

        const existingAcc = await StaffAccountModel.findOne({
            'primary_number.country_code': { $in: [cleanCc, `+${cleanCc}`] },
            'primary_number.number': cleanMobile,
            dropped_account: { $ne: true }
        }).lean()

        if (existingAcc && existingAcc.auth_provider === 'CENTRAL_AUTH') {
            return res.status(403).json(
                errorResponse('Password resets for this account are managed by Alliance Central Auth', 403)
            )
        }

        const hashedPassword = await bcrypt.hash(new_password, 10);
        await StaffAccountModel.updateOne({
            'primary_number.country_code': { $in: [cleanCc, `+${cleanCc}`] },
            'primary_number.number': cleanMobile,
            dropped_account: { $ne: true }
        }, {
            $set: {
                'primary_number.country_code': cleanCc,
                text_password: hashedPassword,
                last_tp_changed: new Date()
            }
        })

        res.status(201).json(successResponse('Password change success'))

    } catch (error) {
        next(error)
    }
}



module.exports = {
    doSignIn, generateToken, rotateToken, resetTextPassword, changeTextPassword
}

