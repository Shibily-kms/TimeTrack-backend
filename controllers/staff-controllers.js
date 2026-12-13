const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const StaffModel = require('../models/staff-model')
const StaffAccountModel = require('../models/staff-account')
const StaffWorksModel = require('../models/staff_works_model')
const DesignationModel = require('../models/designation_models')
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { successResponse, errorResponse } = require('../helpers/response-helper')
const { schedulerFunction } = require('../controllers/auto-fun-controller');
const { findStaffByPrimaryNumber, normalizeCountryCode } = require('../services/staffServices');
const { YYYYMMDDFormat } = require('../helpers/dateUtils');
const staffServices = require('../services/staffServices');
const centralAuthService = require('../services/central_auth_services');
const { findLastNumber } = require('../helpers/id-helper');

const stripCountryCodePlus = (cc, fallback = '') => {
    const clean = String(cc || fallback).trim().replace(/^\++/, '').replace(/\D/g, '')
    return clean || fallback
}

const sanitizeContactCountryCode = (contactObj) => {
    if (!contactObj || typeof contactObj !== 'object') return contactObj
    const plain = contactObj._doc ? { ...contactObj._doc } : { ...contactObj }
    if (plain.country_code !== undefined && plain.country_code !== null) {
        plain.country_code = stripCountryCodePlus(plain.country_code, plain.number ? '91' : '')
    }
    return plain
}



const checkUserActive = async (req, res, next) => {
    try {

        const user = await StaffModel.findOne({ _id: new ObjectId(req.user.acc_id), delete: { $ne: true } })
        if (!user) {
            return res.status(404).json(errorResponse('This account as been deleted', 404))
        }

        const designation_details = await DesignationModel.findById({ _id: user.designation }, { delete: 0, name: 0, updatedAt: 0, __v: 0, createdAt: 0 })

        const activeData = {
            worker_uuid: user?.uuid || null,
            sid: user?.sid,
            first_name: user._doc.first_name,
            last_name: user._doc.last_name,
            designation: designation_details,
            dob: user._doc.dob,
            profile_image: user._doc?.profile_image || null,
            status: user._doc.delete ? 'Left' : 'Active',
            punch_type: user._doc.punch_type,
            auto_punch_out: user._doc.auto_punch_out,
            origins_list: user._doc.origins_list,
        }

        res.status(201).json(successResponse('This is active user', activeData))
    } catch (error) {
        next(error)
    }
}

const getSingeStaffInfo = async (req, res, next) => {
    try {

        const acc_id = req.params.accId
        const { initial, profession } = req.query
        const userData = await StaffModel.findOne({ _id: new ObjectId(acc_id) }).populate('designation', 'designation')
        const accountData = await StaffAccountModel.findOne({ acc_id: new ObjectId(acc_id) })
        const profileCompletionData = await staffServices.staffDataVerificationStatus(acc_id)


        const responseData = {}

        const linkedWorkerUuid = userData._doc.uuid || accountData?._doc?.worker_uuid || null
        let centralAuthInfo = null
        if (linkedWorkerUuid && centralAuthService.isCentralAuthEnabled()) {
            centralAuthInfo = await centralAuthService.getWorkerAuthDetails(linkedWorkerUuid)
        }

        // from user Data
        responseData._id = userData._doc._id
        responseData.worker_uuid = linkedWorkerUuid
        responseData.sid = userData._doc.sid
        responseData.first_name = userData._doc.first_name
        responseData.last_name = userData._doc.last_name
        responseData.gender = userData._doc.gender
        responseData.dob = userData._doc.dob
        responseData.delete = userData._doc.delete || false
        responseData.designation = userData._doc.designation.designation || null
        responseData.designation_id = userData._doc.designation._id
        responseData.secondary_number = sanitizeContactCountryCode(userData._doc.secondary_number)
        responseData.whatsapp_number = sanitizeContactCountryCode(userData._doc.whatsapp_number)

        // from account data (enriched with Central Auth mobile verification when available)
        responseData.primary_number = accountData?._doc?.primary_number
            ? {
                ...sanitizeContactCountryCode(accountData._doc.primary_number),
                verified:
                    centralAuthInfo?.mobile_verified_at ||
                    accountData._doc.primary_number?.verified ||
                    null
            }
            : null

        // from other
        responseData.profile_status = profileCompletionData.percentage
        responseData.pro_account = accountData._doc.pro_account

        if (profession) {
            responseData.current_salary = userData._doc.current_salary
            responseData.current_working_days = userData._doc.current_working_days
            responseData.current_working_time = userData._doc.current_working_time
            responseData.balance_CF = userData._doc.balance_CF
            responseData.punch_type = userData._doc.punch_type
            responseData.auto_punch_out = userData._doc.auto_punch_out
            responseData.official_number = sanitizeContactCountryCode(userData._doc.official_number)
            responseData.join_date = userData._doc.join_date
            responseData.work_mode = userData._doc.work_mode
            responseData.e_type = userData._doc.e_type
            responseData.resign_date = userData._doc.resign_date
            responseData.deleteReason = userData._doc.deleteReason
        }

        if (!initial) {
            responseData.address = userData._doc.address
            responseData.blood_group = userData._doc.blood_group
            responseData.whatsapp_number = userData._doc.whatsapp_number
            responseData.last_tp_changed =
                centralAuthInfo?.credential_meta?.password_changed_at ||
                centralAuthInfo?.credential_meta?.password_set_at ||
                accountData._doc.last_tp_changed
            responseData.email_address = userData._doc.email_address?.mail
                ? userData._doc.email_address
                : accountData._doc.email_address

        }

        res.status(201).json(successResponse('Profile details', responseData))

    } catch (error) {
        next(error)
    }
}

const updateProfile = async (req, res, next) => {
    const { staff_id, ...data } = req.body

    if (!staff_id || !data.address || !data.place || !data.post || !data.district || !data.pin_code || !data.email_id) {
        return res.status(409).json(errorResponse('Request body is missing', 409))
    }

    const updateData = await StaffModel.updateOne({ _id: new ObjectId(staff_id) }, {
        $set: {
            'address.address': data.address,
            'address.place': data.place,
            'address.post': data.post,
            'address.pin_code': data.pin_code,
            'address.district': data.district,
            'address.state': data.state,
            'email_id': data.email_id,
            'gender': data.gender,
            'contact2': data.contact2,
            'whatsapp': data.whatsapp,
        }
    })

    if (!updateData?.modifiedCount) {
        return res.status(404).json(errorResponse('Invalid staff Id', 404))
    }

    res.status(201).json(successResponse('Updated'))

}

const getAllStaffs = async (req, res, next) => {
    try {
        const { all, nameOnly, originList } = req.query

        let matchStages = {}
        let projectStage = {}

        // If not 'all'
        if (!all) {
            matchStages = { delete: { $ne: true } }
        }

        // if not 'name only'
        if (!nameOnly) {
            projectStage = {
                sid: 1,
                primary_number: { $arrayElemAt: ['$accData.primary_number', 0] },
                current_salary: 1,
                current_working_days: 1,
                current_working_time: 1,
                work_mode: 1,
                e_type: 1,
                dob: 1,
                join_date: 1
            }
        }

        if (originList === 'Yes') {
            projectStage = {
                ...projectStage,
                allowed_origins: { $arrayElemAt: ["$accData.allowed_origins", 0] }
            }
        }

        const staffList = await StaffModel.aggregate([
            {
                $match: matchStages
            },
            {
                $lookup: {
                    from: 'existing_designations',
                    localField: 'designation',
                    foreignField: '_id',
                    as: 'desiData'
                }
            },
            {
                $lookup: {
                    from: 'staff_accounts',
                    localField: '_id',
                    foreignField: 'acc_id',
                    as: 'accData'
                }
            },
            {
                $project: {
                    first_name: 1, last_name: 1,
                    worker_uuid: '$uuid',
                    full_name: { $concat: ["$first_name", " ", "$last_name"] },
                    'designation._id': { $arrayElemAt: ['$desiData._id', 0] },
                    'designation.designation': { $arrayElemAt: ['$desiData.designation', 0] },
                    delete: 1,
                    deleteReason: 1,
                    createdAt: 1,
                    pro_account: {
                        $gt: [
                            {
                                $size: {
                                    $filter: {
                                        input: { $ifNull: [{ $getField: { field: "pro_account", input: { $arrayElemAt: ["$accData", 0] } } }, []] },
                                        as: "item",
                                        cond: { $eq: ["$$item.origin", "ttcr"] }
                                    }
                                }
                            },
                            0
                        ]
                    },
                    ...projectStage
                }
            },
            {
                $sort: {
                    full_name: 1
                }
            }

        ])

        const cleanStaffList = staffList.map((item) => ({
            ...item,
            ...(item.primary_number
                ? { primary_number: sanitizeContactCountryCode(item.primary_number) }
                : {})
        }))

        res.status(201).json(successResponse('Staff account list', cleanStaffList))

    } catch (error) {
        next(error)
    }
}

const getFilterWorkers = async (req, res, next) => {
    try {
        const { origins } = req.query

        const workers = await StaffModel.aggregate([
            {
                $match: {
                    delete: { $ne: true }
                }
            },
            {
                $lookup: {
                    from: 'staff_accounts',
                    localField: '_id',
                    foreignField: 'acc_id',
                    as: 'accData'
                }
            },
            {
                $match: {
                    'accData.allowed_origins': { $in: origins?.split(',') || [] }
                }
            },
            {
                $project: {
                    full_name: { $concat: ["$first_name", " ", "$last_name"] },
                    worker_uuid: '$uuid',
                    origins: { $arrayElemAt: ['$accData.allowed_origins', 0] }
                }
            }
        ])

        res.status(201).json(successResponse('Staff account list', workers))

    } catch (error) {
        next(error)
    }
}

const newPassword = async (req, res, next) => {
    try {
        const { country_code, mobile_number, newPass } = req.body

        if (!country_code || !mobile_number || !newPass) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const cleanCc = normalizeCountryCode(country_code, '91')
        const cleanMobile = String(mobile_number || '').trim().replace(/\D/g, '')
        const hashedPassword = await bcrypt.hash(newPass, 10);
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

//*v2
const getInitialAccountInfo = async (req, res, next) => {
    try {
        const acc_id = req.query.accId || req.user.acc_id
        const dvc_id = req.user.dvc_id || null

        if (!acc_id) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const accountInfo = await StaffAccountModel.findOne({ acc_id: new ObjectId(acc_id) })
        const userInfo = await StaffModel.findOne({ _id: new ObjectId(acc_id) }).populate('designation', 'designation')
        const profileCompletionData = await staffServices.staffDataVerificationStatus(acc_id)

        const responseObj = {
            acc_id: acc_id,
            worker_uuid: userInfo._doc.uuid || accountInfo?._doc?.worker_uuid || null,
            dvc_id: dvc_id || null,
            first_name: userInfo._doc.first_name,
            last_name: userInfo._doc.last_name,
            dob: userInfo._doc.dob,
            sid: userInfo._doc.sid,
            designation: userInfo._doc.designation.designation,
            designation_id: userInfo._doc.designation._id,
            punch_type: userInfo._doc.punch_type,
            auto_punch_out: userInfo._doc.auto_punch_out || null,
            delete: userInfo._doc.delete || false,
            allowed_origins: accountInfo._doc.allowed_origins || [],
            pro_account: accountInfo?.pro_account,
            profile_status: profileCompletionData?.percentage || 0
        }

        res.status(201).json(successResponse('Account initial info', responseObj))

    } catch (error) {
        next(error)
    }
}

const updateWorkerAddress = async (req, res, next) => {
    try {

        const { gender, ...address } = req.body
        const acc_id = req.params.accId

        if (!gender || !address.place || !address.post || !address.state || !address.country) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const userData = await StaffModel.findOne({ _id: new ObjectId(acc_id), delete: { $ne: true } })

        if (!userData) {
            return res.status(404).json(errorResponse('Invalid account Id', 404))
        }

        await StaffModel.updateOne({ _id: new ObjectId(acc_id) }, {
            $set: {
                gender: gender,
                blood_group: req.body.blood_group || null,
                'address.address': address.address || null,
                'address.place': address.place || null,
                'address.post': address.post || null,
                'address.pin_code': address.pin_code || null,
                'address.district': address.district || null,
                'address.state': address.state || null,
                'address.country': address.country || null,
            }
        })

        res.status(201).json(successResponse('Address updated'))

    } catch (error) {
        next(error)
    }
}

const updateWorkerContact = async (req, res, next) => {
    try {

        const { type, contact } = req.body
        const acc_id = req.params.accId

        if (!type || !contact) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        // Primary (login) mobile number is strictly HR-managed via TT Controller
        if (type === 'primary_number') {
            return res.status(403).json(
                errorResponse('Login mobile number can only be updated by HR Administration.', 403)
            )
        }

        const userData = await StaffModel.findOne({ _id: new ObjectId(acc_id), delete: { $ne: true } })
        const accountData = await StaffAccountModel.findOne({ acc_id: new ObjectId(acc_id), dropped_account: { $ne: true } })

        if (!userData || !accountData) {
            return res.status(404).json(errorResponse('Invalid account Id', 404))
        }

        const normalizedContact =
            type !== 'email_address' && contact && typeof contact === 'object'
                ? {
                    ...contact,
                    country_code: stripCountryCodePlus(contact.country_code, contact.number ? '91' : ''),
                    number: contact.number ? String(contact.number).trim().replace(/\D/g, '') : ''
                }
                : contact

        // Primary number and secondary number match validation
        if (type === 'primary_number' && stripCountryCodePlus(userData._doc.secondary_number?.country_code) === normalizedContact.country_code
            && userData._doc.secondary_number?.number === normalizedContact.number
        ) {
            return res.status(400).json(errorResponse('The Primary and Secondary numbers cannot be the same.', 400))
        }

        if (type === 'secondary_number' && stripCountryCodePlus(accountData._doc.primary_number?.country_code, '91') === normalizedContact.country_code
            && accountData._doc.primary_number?.number === normalizedContact.number
        ) {
            return res.status(400).json(errorResponse('The Primary and Secondary numbers cannot be the same.', 400))
        }

        // Check the primary number is Unique
        if (type === 'primary_number') {
            const accountValidation = await StaffAccountModel.findOne({
                'primary_number.country_code': { $in: [normalizedContact.country_code, `+${normalizedContact.country_code}`] },
                'primary_number.number': normalizedContact.number,
                dropped_account: { $ne: true }
            })

            if (accountValidation && String(accountValidation._doc.acc_id) !== String(acc_id)) {
                return res.status(400).json(errorResponse('This primary number is currently used by another contact.', 400))
            }

            const linkedWorkerUuid = userData._doc.uuid || accountData._doc.worker_uuid
            if (linkedWorkerUuid && centralAuthService.isCentralAuthEnabled()) {
                await centralAuthService.updateWorkerPrimaryMobile({
                    workerUuid: linkedWorkerUuid,
                    countryCode: normalizedContact.country_code || '91',
                    mobileNumber: normalizedContact.number,
                    revokeSessions: true,
                    reason: 'Updated primary number via TimeTrack',
                    actorId: req.user?.worker_uuid || req.user?.acc_id || acc_id
                })
            }
        }

        // Update

        if (type === 'primary_number') {
            await StaffAccountModel.updateOne({ acc_id: new ObjectId(acc_id) }, {
                $set: {
                    primary_number: {
                        country_code: normalizedContact.country_code || '91',
                        number: normalizedContact.number,
                        verified: null
                    }
                }
            })
        } else if (type === 'email_address') {
            await Promise.all([
                StaffModel.updateOne({ _id: new ObjectId(acc_id) }, {
                    $set: { email_address: contact }
                }),
                StaffAccountModel.updateOne({ acc_id: new ObjectId(acc_id) }, {
                    $set: { email_address: contact }
                })
            ])
        } else {
            await StaffModel.updateOne({ _id: new ObjectId(acc_id) }, {
                $set: {
                    [type]: normalizedContact
                }
            })
        }

        res.status(201).json(successResponse('Contact updated'))

    } catch (error) {
        next(error)
    }
}

const removeWorkerContact = async (req, res, next) => {
    try {
        const { type } = req.query
        const acc_id = req.params.accId

        if (!type) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const userData = await StaffModel.findOne({ _id: new ObjectId(acc_id), delete: { $ne: true } })
        const accountData = await StaffAccountModel.findOne({ acc_id: new ObjectId(acc_id), dropped_account: { $ne: true } })

        if (!userData || !accountData) {
            return res.status(404).json(errorResponse('Invalid account Id', 404))
        }

        if (!['secondary_number', 'official_number'].includes(type)) {
            return res.status(404).json(errorResponse('Can not remove this type number', 404))
        }

        await StaffModel.updateOne({ _id: new ObjectId(acc_id) }, {
            $set: {
                [type]: {}
            }
        })

        res.status(201).json(successResponse('Contact Removed'))
    } catch (error) {
        next(error)
    }
}

const createAccount = async (req, res, next) => {
    try {
        const { first_name, last_name, primary_number, dob, designation } = req.body

        if (!first_name || !last_name || !primary_number?.number || !dob || !designation) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const primaryCc = normalizeCountryCode(primary_number?.country_code, '91')
        const primaryMobile = String(primary_number?.number || '').trim().replace(/\D/g, '')

        let existingUser = await findStaffByPrimaryNumber(primaryCc, primaryMobile)
        if (existingUser) {
            return res.status(409).json(errorResponse('This Primary number already exists', 409))
        }

        const rawWhatsapp = req.body.whatsapp_number?.number
            ? req.body.whatsapp_number
            : req.body.whatsapp?.number
                ? req.body.whatsapp
                : null

        // work time convert
        const timeSplit = req.body.current_working_time.split(':')
        current_working_time = (timeSplit[0] * 3600) + (timeSplit[1] * 60)

        // sid create
        const thisYear = new Date().getFullYear()
        let lastNumber = await findLastNumber('last_sid')
        lastNumber = String(lastNumber).padStart(3, '0');
        const sid = `AWS${thisYear}${lastNumber}`

        // Create staff data

        const staffObj = {
            sid: sid,
            first_name: req.body.first_name || '',
            last_name: req.body.last_name || '',
            gender: req.body.gender || '',
            address: {
                address: req.body.first_name || '',
                place: req.body.place || '',
                post: req.body.post || '',
                pin_code: req.body.pin_code || '',
                district: req.body.district || '',
                state: req.body.state || '',
                country: req.body.country || 'India',
            },
            designation: req.body.designation ? new ObjectId(req.body.designation) : undefined,
            dob: req.body.dob || '',
            current_salary: req.body.current_salary || 0,
            current_working_days: req.body.current_working_days || 0,
            current_working_time: current_working_time || 0,
            balance_CF: 0,
            punch_type: 'scanner',
            blood_group: req.body.blood_group || null,
            secondary_number: req.body.secondary_number?.number ?
                {
                    country_code: normalizeCountryCode(req.body.secondary_number?.country_code, '91'),
                    number: String(req.body.secondary_number?.number).trim().replace(/\D/g, '')
                } : undefined,
            official_number: req.body.official_number?.number ?
                {
                    country_code: normalizeCountryCode(req.body.official_number?.country_code, '91'),
                    number: String(req.body.official_number?.number).trim().replace(/\D/g, '')
                } : undefined,
            whatsapp_number: rawWhatsapp?.number ?
                {
                    country_code: normalizeCountryCode(rawWhatsapp?.country_code, '91'),
                    number: String(rawWhatsapp?.number).trim().replace(/\D/g, '')
                } : undefined,
            join_date: req.body.join_date || '',
            work_mode: req.body.work_mode || '',
            e_type: req.body.e_type || '',
            email_address: req.body.email_id ? { mail: req.body.email_id } : undefined
        }
        const staffData = await StaffModel.create(staffObj)

        if (staffData) {
            //update Designation
            const addDesignation = await DesignationModel.findOneAndUpdate(
                { _id: designation },
                { $push: { name: staffData._id } },
                { new: true }
            );

            if (!addDesignation) {
                await StaffModel.deleteOne({ _id: new ObjectId(staffData._id) })
                return res.status(409).json(errorResponse('Invalid designation Id'))
            }

            if (centralAuthService.isCentralAuthEnabled()) {
                let centralAccount = null
                try {
                    centralAccount = await centralAuthService.provisionWorkerAccount({
                        workerUuid: staffData.uuid,
                        countryCode: primaryCc,
                        mobileNumber: primaryMobile,
                        channel: req.body.otp_channel || 'SMS',
                        timetrackAccId: staffData._id,
                        staffSid: sid,
                        actorId: req.user?.worker_uuid || req.user?.acc_id || 'timetrack-hr',
                        idempotencyKey: req.headers['idempotency-key'] || `tt-acc-${staffData._id}`
                    })
                } catch (authErr) {
                    // Roll back local StaffModel & Designation push if Central Auth rejects provisioning
                    await Promise.all([
                        StaffModel.deleteOne({ _id: new ObjectId(staffData._id) }),
                        DesignationModel.updateOne(
                            { _id: designation },
                            { $pull: { name: staffData._id } }
                        )
                    ])
                    return res.status(authErr.statusCode || 502).json(
                        errorResponse(authErr.message || 'Central Auth provisioning failed', authErr.statusCode || 502)
                    )
                }

                const accountObj = {
                    acc_id: new ObjectId(staffData._id),
                    worker_uuid: staffData?.uuid,
                    auth_provider: 'CENTRAL_AUTH',
                    primary_number: {
                        country_code: primaryCc,
                        number: primaryMobile
                    },
                    email_address: {
                        mail: req.body.email_id
                    },
                    allowed_origins: [],
                    text_password: null
                }
                await StaffAccountModel.create(accountObj)

                return res.status(201).json(successResponse('Account created', {
                    acc_id: staffData._id,
                    sid: sid,
                    worker_uuid: staffData.uuid,
                    auth_status: centralAccount?.status || 'PENDING'
                }))
            }

            // Fallback ONLY when CENTRAL_AUTH_ENABLED=false explicitly (never use predictable DOB!)
            const randomInitialSecret = crypto.randomBytes(16).toString('base64url')
            const hashedPassword = await bcrypt.hash(randomInitialSecret, 10);

            const accountObj = {
                acc_id: new ObjectId(staffData._id),
                worker_uuid: staffData?.uuid,
                auth_provider: 'LEGACY',
                primary_number: {
                    country_code: primaryCc,
                    number: primaryMobile
                },
                email_address: {
                    mail: req.body.email_id
                },
                allowed_origins: [],
                text_password: hashedPassword
            }
            await StaffAccountModel.create(accountObj)

            res.status(201).json(successResponse('Account created', { acc_id: staffData._id, worker_uuid: staffData.uuid }))

        } else {
            throw Error('Unknown error')
        }

    } catch (error) {
        next(error)
    }
}

const adminUpdateWorkerInfo = async (req, res, next) => {
    try {
        let { _id, first_name, last_name, gender, dob, designation_id, sid,
            current_salary, current_working_days, current_working_time } = req.body

        if (!_id || !first_name || !last_name || !gender || !designation_id || !dob || !current_working_time || !sid) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const timeSplit = current_working_time.split(':')
        current_working_time = (timeSplit[0] * 3600) + (timeSplit[1] * 60)

        const staff = await StaffModel.findOne({ _id: new ObjectId(_id), delete: { $ne: true } })

        // Update in StaffData DB
        await StaffModel.updateOne({ _id: new ObjectId(_id) }, {
            $set: {
                sid: sid,
                first_name,
                last_name,
                gender: gender,
                designation: new ObjectId(designation_id),
                dob,
                'address.address': req.body.address,
                'address.place': req.body.place,
                'address.post': req.body.post,
                'address.pin_code': req.body.pin_code,
                'address.district': req.body.district,
                'address.state': req.body.state,
                current_salary,
                current_working_days,
                current_working_time,
                join_date: req.body.join_date,
                work_mode: req.body.work_mode,
                e_type: req.body.e_type,
                blood_group: req.body.blood_group
            }
        })

        if (staff && staff.designation != designation_id) {
            // Pull
            await DesignationModel.updateOne({ _id: new ObjectId(staff.designation) }, {
                $pull: {
                    name: new ObjectId(_id)
                }
            })
            // Push
            await DesignationModel.updateOne({ _id: new ObjectId(designation_id) }, {
                $push: {
                    name: new ObjectId(_id)
                }
            })
        }

        res.status(201).json(successResponse('Profile updated'))

    } catch (error) {
        next(error)
    }
}

const deleteStaffAccount = async (req, res, next) => {
    try {
        const { resign_date, reason } = req.query
        const acc_id = req.params.accId

        if (!resign_date || !reason) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const staffData = await StaffModel.findOne({ _id: new ObjectId(acc_id), delete: { $ne: true } }).lean()
        if (!staffData) {
            return res.status(404).json(errorResponse('Invalid account Id', 404))
        }

        const accountData = await StaffAccountModel.findOne({ acc_id: new ObjectId(acc_id) }).lean()
        const linkedWorkerUuid = staffData.uuid || accountData?.worker_uuid || null

        // Disable in Central Auth first so all active Web & Android sessions are immediately revoked
        if (linkedWorkerUuid && centralAuthService.isCentralAuthEnabled()) {
            await centralAuthService.updateWorkerAuthStatus({
                workerUuid: linkedWorkerUuid,
                status: 'DISABLED',
                reason,
                actorId: req.user?.worker_uuid || req.user?.acc_id || 'timetrack-admin'
            })
        }

        // Always soft-delete to preserve worker identity & audit trail across Alliance systems
        const obj = {
            status: 'Resigned',
            date: new Date(),
            reason
        }

        const doDelete = await StaffModel.updateOne(
            { _id: new ObjectId(acc_id), delete: { $ne: true } },
            {
                $set: {
                    delete: true,
                    deleteReason: obj,
                    resign_date
                }
            }
        )

        await StaffAccountModel.updateOne({ acc_id: new ObjectId(acc_id) }, {
            $set: {
                dropped_account: true
            }
        })

        await DesignationModel.updateOne({ name: { $in: [new ObjectId(acc_id)] } }, {
            $pull: { name: new ObjectId(acc_id) }
        })

        if (doDelete.modifiedCount <= 0) {
            return res.status(404).json(errorResponse('Invalid account Id', 404))
        }

        return res.status(201).json(successResponse('Account disabled and soft deleted'))

    } catch (error) {
        next(error)
    }
}

const updateSettings = async (req, res, next) => {
    try {
        const { punch_type, auto_punch_out, allowed_origins } = req.body
        const acc_id = req.params.accId

        if (!punch_type) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        // Update in Data
        const updateData = await StaffModel.updateOne({ _id: new ObjectId(acc_id), delete: { $ne: true } }, {
            $set: {
                punch_type,
                auto_punch_out: punch_type !== 'scanner' ? auto_punch_out : null,
                origins_list: allowed_origins
            }
        })

        // Update in account data
        await StaffAccountModel.updateOne({ acc_id: new ObjectId(acc_id) }, {
            $set: {
                allowed_origins: allowed_origins
            }
        })

        if (!updateData.modifiedCount) {
            return res.status(400).json(errorResponse('Invalid account Id', 400))
        }

        res.status(201).json(successResponse('Settings updated'))

        // Recall Scheduler Function for reschedule
        schedulerFunction()


    } catch (error) {
        next(error)
    }
}

const updateWorkerCommonData = async (req, res, next) => {
    try {
        let { current_working_days, current_working_time } = req.body

        if (!current_working_days) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        let setObj = {
            current_working_days: Number(current_working_days)
        }

        if (current_working_time) {
            const timeSplit = current_working_time.split(':')
            current_working_time = (timeSplit[0] * 3600) + (timeSplit[1] * 60)

            setObj['current_working_time'] = current_working_time
        }

        await StaffModel.updateMany({
            $or: [
                { delete: { $ne: true } },
                { delete: { $exists: false } }
            ]
        }, {
            $set: setObj
        })

        res.status(201).json(successResponse("Updated", {}, 201))

    } catch (error) {
        next(error)
    }
}

const getStaffStatusByOrigin = async (req, res, next) => {
    try {
        let { origins, last_action, limit } = req.query

        if (!origins) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        origins = origins?.split(' ')
        const today = YYYYMMDDFormat(new Date())

        const data = await StaffAccountModel.aggregate([
            {
                $match: {
                    allowed_origins: { $in: origins }
                }
            },
            {
                $lookup: {
                    from: 'staff_works_details',
                    let: { dateField: today, accIdField: '$acc_id' },
                    pipeline: [
                        {
                            $match: {
                                $expr: {
                                    $and: [
                                        { $eq: ["$name", "$$accIdField"] }, // First condition
                                        { $eq: ["$date", "$$dateField"] }  // Second condition
                                    ]
                                }
                            }
                        }
                    ],
                    as: 'workData'
                }
            },
            {
                $lookup: {
                    from: 'leave_application_list',
                    let: { dateField: today, accIdField: '$acc_id' },
                    pipeline: [
                        {
                            $match: {
                                $expr: {
                                    $and: [
                                        { $eq: ["$staff_id", "$$accIdField"] }, // First condition
                                        { $eq: [{ $arrayElemAt: [{ $arrayElemAt: ["$approved_days", 0] }, 0] }, "$$dateField"] }  // Second condition
                                    ]
                                }
                            }
                        }
                    ],
                    as: 'leaveData'
                }
            },
            {
                $lookup: {
                    from: "staff_datas",
                    localField: 'acc_id',
                    foreignField: '_id',
                    as: 'staffData'
                }
            },
            {
                $lookup: {
                    from: "existing_designations",
                    localField: 'staffData.designation',
                    foreignField: '_id',
                    as: 'designationData'
                }
            },
            {
                $project: {
                    acc_id: 1,
                    worker_uuid: 1,
                    first_name: { $arrayElemAt: ['$staffData.first_name', 0] },
                    last_name: { $arrayElemAt: ['$staffData.last_name', 0] },
                    designation: { $arrayElemAt: ['$designationData.designation', 0] },
                    punch_list: { $arrayElemAt: ['$workData.punch_list', 0] },
                    leave_id: { $arrayElemAt: ['$leaveData.token_id', 0] },
                    punch_last_action: { $arrayElemAt: ['$workData.updatedAt', 0] }
                }
            },
            {
                $project: {
                    acc_id: 1,
                    worker_uuid: 1,
                    first_name: 1,
                    last_name: 1,
                    designation: 1,
                    punch_last_action: 1,
                    status: {
                        $cond: {
                            if: { $isArray: "$punch_list" }, // Check punch_list first
                            then: {
                                $cond: {
                                    if: { $eq: [{ $arrayElemAt: ["$punch_list.out", -1] }, null] },
                                    then: "IN", // If last out is null, status is IN (even if leave_id exists)
                                    else: "OUT" // If last out exists, status is OUT
                                }
                            },
                            else: {
                                $cond: {
                                    if: { $ifNull: ["$leave_id", false] }, // If no punch_list, check leave_id
                                    then: "LEAVE",
                                    else: "PENDING"
                                }
                            }
                        }
                    },
                }
            },
            {
                $sort: (last_action === 'Yes'
                    ? { punch_last_action: -1 }
                    : { first_name: 1, last_name: 1 })
            },
            ...(limit && Number(limit) ? [{ $limit: Number(limit) }] : []),

        ])

        res.status(201).json(successResponse("Updated", data, 201))

    } catch (error) {
        next(error)
    }
}

const getProfileDataVerification = async (req, res, next) => {
    try {
        const { accId } = req.params

        const staffData = await StaffModel.findOne({ _id: accId })

        if (!staffData) {
            return res.status(404).json(errorResponse('Invalid staff Id', 404))
        }

        const data = await staffServices.staffDataVerificationStatus(accId)

        res.status(201).json(successResponse('Profile verification data', data, 201))

    } catch (error) {
        next(error)
    }
}

const verifyAndAddProAccount = async (req, res, next) => {
    try {
        const { worker_id } = req.body

        if (!worker_id) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const userData = await StaffModel.findOne({ _id: worker_id, delete: { $ne: true } })
        const accountData = await StaffAccountModel.findOne({ acc_id: worker_id, dropped_account: { $ne: true } })

        //? Verify
        // id is correct
        if (!userData || !accountData) {
            return res.status(404).json(errorResponse('Invalid worker id', 404))
        }

        // already pro account
        if (accountData?.pro_account?.filter((a) => a?.origin === 'ttcr')?.[0]) {
            return res.status(400).json(errorResponse('This is already pro account', 400))
        }

        const obj = {
            primary_number: 'ok',
            whatsapp_number: 'ok',
            s_write_access: 'ok',
            e_type: 'ok'
        }

        // primary number checkup (supports both local verified timestamp and Central Auth verification)
        let isPrimaryVerified = Boolean(accountData?.primary_number?.verified)
        const linkedWorkerUuid = userData?.uuid || accountData?.worker_uuid || null

        if (!isPrimaryVerified && linkedWorkerUuid && centralAuthService.isCentralAuthEnabled()) {
            const centralInfo = await centralAuthService.getWorkerAuthDetails(linkedWorkerUuid)
            if (centralInfo?.status === 'ACTIVE' && centralInfo?.mobile_verified_at) {
                isPrimaryVerified = true
                await StaffAccountModel.updateOne(
                    { acc_id: worker_id },
                    { $set: { 'primary_number.verified': new Date(centralInfo.mobile_verified_at) } }
                )
            }
        }

        if (!isPrimaryVerified) {
            obj.primary_number = 'Primary number not verified'
        }

        // whatsapp number checkup
        if (!userData?.whatsapp_number?.verified) {
            obj.whatsapp_number = 'Whatsapp number not verified'
        }
        // write access checkup
        if (!accountData?.allowed_origins?.includes('ttcr_stfAcc_write')) {
            obj.s_write_access = 'No Staff account write access'
        }
        // primary number checkup
        if (userData?.e_type !== 'Full time') {
            obj.e_type = 'Employee type not full time'
        }

        if (obj?.primary_number !== 'ok' || obj?.whatsapp_number !== 'ok' || obj?.s_write_access !== 'ok' || obj?.e_type !== 'ok') {
            return res.status(200).json(successResponse('Verification completed', obj, 200))
        }

        // convert to pro account
        await StaffAccountModel.updateOne({ acc_id: worker_id }, {
            $push: {
                pro_account: {
                    origin: 'ttcr',
                    assign_date: new Date()
                }
            }
        })

        res.status(200).json(successResponse('Account convert to pro account ', obj, 200))

    } catch (error) {
        next(error)
    }
}

const getAllProAccounts = async (req, res, next) => {
    try {
        const list = await StaffAccountModel.aggregate([
            {
                $match: {
                    $expr: {
                        $gt: [{ $size: { $ifNull: ["$pro_account", []] } }, 0]
                    }
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'acc_id',
                    foreignField: '_id',
                    as: 'userData'
                }
            },
            {
                $project: {
                    acc_id: '$acc_id',
                    full_name: { $concat: [{ $arrayElemAt: ['$userData.first_name', 0] }, " ", { $arrayElemAt: ['$userData.last_name', 0] }] },
                    pro_account: 1
                }
            }
        ])

        res.status(200).json(successResponse('All pro accounts', list, 200))
    } catch (error) {
        next(error)
    }
}

const deactivateProAccount = async (req, res, next) => {
    try {
        const { worker_id, origin } = req.query

        if (!worker_id || !origin) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        // check pro account
        const staff = await StaffAccountModel.findOne({ acc_id: worker_id })
        const pro = staff?.pro_account || []

        if (!pro?.filter((a) => a.origin === origin)?.[0]) {
            return res.status(404).json(errorResponse('Invalid pro account', 404))
        }

        // deactivate
        await StaffAccountModel.updateOne({ acc_id: worker_id }, {
            $pull: {
                pro_account: { origin }
            }
        })

        res.status(200).json(successResponse('Deactivated', {}, 200))

    } catch (error) {
        next(error)
    }
}

const getStaffListOriginBase = async (req, res, next) => {
    try {
        const { origin_id } = req.params

        const regexText = `^${origin_id}`

        const staffList = await StaffAccountModel.aggregate([
            {
                $match: {
                    dropped_account: { $ne: true },
                    allowed_origins: {
                        $elemMatch: { $regex: regexText, $options: "i" }  // Case-insensitive match for "ttcr" at the start
                    }
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'acc_id',
                    foreignField: '_id',
                    as: 'staffDatas'
                }
            },
            {
                $project: {
                    staff_id: '$acc_id',
                    full_name: { $concat: [{ $arrayElemAt: ['$staffDatas.first_name', 0] }, ' ', { $arrayElemAt: ['$staffDatas.last_name', 0] }] },
                    allowed_origins: 1
                }
            }
        ])

        res.status(200).json(successResponse('Staff list base origin list', staffList, 201))

    } catch (error) {
        next(error)
    }
}



const adminUpdateWorkerPrimaryMobile = async (req, res, next) => {
    try {
        const acc_id = req.params.accId
        const { country_code = '91', mobile_number, reason = 'HR updated primary mobile number' } = req.body

        if (!acc_id || !mobile_number || String(mobile_number).trim().length < 7) {
            return res.status(409).json(errorResponse('Valid primary mobile number is required', 409))
        }

        const cleanCc = normalizeCountryCode(country_code, '91')
        const cleanNumber = String(mobile_number).replace(/\D/g, '')

        const [userData, accountData] = await Promise.all([
            StaffModel.findOne({ _id: new ObjectId(acc_id), delete: { $ne: true } }),
            StaffAccountModel.findOne({ acc_id: new ObjectId(acc_id), dropped_account: { $ne: true } })
        ])

        if (!userData || !accountData) {
            return res.status(404).json(errorResponse('Invalid account Id', 404))
        }

        if (
            stripCountryCodePlus(userData._doc.secondary_number?.country_code) === cleanCc &&
            userData._doc.secondary_number?.number === cleanNumber
        ) {
            return res.status(400).json(
                errorResponse('The Primary and Secondary numbers cannot be the same.', 400)
            )
        }

        const duplicateAccount = await StaffAccountModel.findOne({
            'primary_number.country_code': { $in: [cleanCc, `+${cleanCc}`] },
            'primary_number.number': cleanNumber,
            dropped_account: { $ne: true }
        })

        if (duplicateAccount && String(duplicateAccount._doc.acc_id) !== String(acc_id)) {
            return res.status(409).json(
                errorResponse('This primary number is currently registered to another worker.', 409)
            )
        }

        const linkedWorkerUuid = userData._doc.uuid || accountData._doc.worker_uuid
        if (linkedWorkerUuid && centralAuthService.isCentralAuthEnabled()) {
            try {
                await centralAuthService.updateWorkerPrimaryMobile({
                    workerUuid: linkedWorkerUuid,
                    countryCode: cleanCc,
                    mobileNumber: cleanNumber,
                    revokeSessions: true,
                    reason: reason || 'HR updated primary mobile number in TimeTrack',
                    actorId: req.user?.worker_uuid || req.user?.acc_id || 'timetrack-hr'
                })
            } catch (authErr) {
                return res.status(authErr.statusCode || 502).json(
                    errorResponse(authErr.message || 'Central Auth mobile update failed', authErr.statusCode || 502)
                )
            }
        }

        const updatedPrimary = {
            country_code: cleanCc,
            number: cleanNumber,
            verified: null
        }

        await StaffAccountModel.updateOne(
            { acc_id: new ObjectId(acc_id) },
            { $set: { primary_number: updatedPrimary } }
        )

        return res.status(200).json(
            successResponse('Primary login mobile number updated', {
                acc_id,
                worker_uuid: linkedWorkerUuid,
                primary_number: updatedPrimary
            })
        )
    } catch (error) {
        next(error)
    }
}

module.exports = {
    createAccount, getAllStaffs, deleteStaffAccount, getSingeStaffInfo, checkUserActive,
    updateProfile, updateSettings, newPassword, getInitialAccountInfo, updateWorkerAddress, updateWorkerContact,
    adminUpdateWorkerInfo, adminUpdateWorkerPrimaryMobile, updateWorkerCommonData, removeWorkerContact, getStaffStatusByOrigin, getProfileDataVerification,
    verifyAndAddProAccount, getAllProAccounts, deactivateProAccount, getStaffListOriginBase, getFilterWorkers

}