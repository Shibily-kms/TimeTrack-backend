const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const StaffModel = require('../models/staff-model')
const StaffWorksModel = require('../models/staff_works_model')
const DesignationModel = require('../models/designation_models')
const { successResponse, errorResponse } = require('../helpers/response-helper')
const { schedulerFunction } = require('../controllers/auto-fun-controller');
const { findStaffByPrimaryNumber, normalizeCountryCode } = require('../services/staffServices');
const { YYYYMMDDFormat } = require('../helpers/dateUtils');
const staffServices = require('../services/staffServices');
const { MOBILE_FIELDS, sameNumber, whatsappVerification, whatsappRecipient } = require('../services/staffContacts')
const centralAuthService = require('../services/central_auth_services');
const { findLastNumber } = require('../helpers/id-helper');
const s3ProfileImageService = require('../services/s3ProfileImageService');
const { sendWorkerNotification } = require('../services/notification_service');

const SHIFT_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const normalizeOptionalShiftTime = (value) => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const clean = String(value).trim();
    if (!clean) return null;
    if (!SHIFT_TIME_PATTERN.test(clean)) return false;
    return clean;
};

const stripCountryCodePlus = (cc, fallback = '') => {
    const clean = String(cc || fallback).trim().replace(/^\++/, '').replace(/\D/g, '')
    return clean || fallback
}

const sanitizeContactCountryCode = (contactObj) => {
    if (!contactObj || typeof contactObj !== 'object') return contactObj
    const plain = typeof contactObj.toObject === 'function' ? contactObj.toObject() : { ...contactObj }
    if (plain?.country_code != null) {
        plain.country_code = stripCountryCodePlus(plain.country_code, plain.number ? '91' : '')
    }
    return plain
}

function parseStaffPhone(contact) {
    const countryCode = String(contact?.country_code || '91').trim().replace(/^\+/, '')
    const number = typeof contact?.number === 'string' ? contact.number.trim() : ''
    if (!/^[1-9]\d{0,2}$/.test(countryCode) || !/^\d{7,14}$/.test(number) ||
        countryCode.length + number.length > 15) return null
    return { country_code: countryCode, number }
}

const PRIMARY_RELATIVE_RELATIONSHIPS = ['Spouse', 'Father', 'Mother', 'Son/Daughter', 'Brother/Sister', 'Guardian', 'Other']
const SECONDARY_RELATIVE_RELATIONSHIPS = ['Spouse', 'Father', 'Mother', 'Son/Daughter', 'Brother/Sister', 'Guardian', 'Friend/Colleague', 'Other']

function parseRelativeContact(contact, forcedType = null) {
    const type = forcedType || (contact?.type === 'secondary' ? 'secondary' : 'primary')
    const name = typeof contact?.name === 'string' ? contact.name.trim() : ''
    const relationship = typeof contact?.relationship === 'string' ? contact.relationship.trim() : ''
    const phone = parseStaffPhone(contact)
    if (!name || name.length > 100 || !relationship || relationship.length > 50 || !phone) {
        return null
    }
    return { type, name, relationship, ...phone }
}

function parseRelativeContacts(relativeContacts, legacyContact) {
    if (Array.isArray(relativeContacts) && relativeContacts.length > 0) {
        const byType = new Map()
        for (const item of relativeContacts) {
            const parsed = parseRelativeContact(item)
            if (!parsed) {
                return { error: 'Enter full name, relationship, and a valid mobile number for each relative contact' }
            }
            if (byType.has(parsed.type)) {
                return { error: `Duplicate ${parsed.type} relative contact` }
            }
            byType.set(parsed.type, parsed)
        }
        return { contacts: Array.from(byType.values()), error: null }
    }
    if (legacyContact && (legacyContact.name || legacyContact.number)) {
        const parsed = parseRelativeContact(legacyContact, 'primary')
        if (!parsed) {
            return { error: 'Enter the relative’s full name, relationship, and a valid mobile number' }
        }
        return { contacts: [parsed], error: null }
    }
    return { contacts: [], error: null }
}

function normalizeRelativeContacts(userData) {
    const list = Array.isArray(userData?.relative_contacts)
        ? userData.relative_contacts
            .map((item) => {
                const plain = typeof item?.toObject === 'function' ? item.toObject() : item
                return plain && (plain.name || plain.number)
                    ? { ...plain, type: plain.type === 'secondary' ? 'secondary' : 'primary' }
                    : null
            })
            .filter(Boolean)
        : []
    if (list.length > 0) return list
    const legacy = userData?.relative_contact
    if (legacy && (legacy.name || legacy.number)) {
        const plain = typeof legacy.toObject === 'function' ? legacy.toObject() : legacy
        return [{ ...plain, type: 'primary' }]
    }
    return []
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
            profile_image: sanitizeProfileImage(user._doc?.profile_image),
            status: user._doc.delete ? 'Left' : 'Active',
            punch_type: user._doc.punch_type,
            auto_punch_out: user._doc.auto_punch_out,
            shift_start_time: user._doc.shift_start_time || null,
            shift_end_time: user._doc.shift_end_time || null,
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
        if (!userData) return res.status(404).json(errorResponse('Invalid account Id', 404))
        const profileCompletionData = await staffServices.staffDataVerificationStatus(acc_id)


        const responseData = {}

        const linkedWorkerUuid = userData.uuid || null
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
        for (const type of MOBILE_FIELDS) {
            const contact = type === 'primary_number'
                ? staffServices.resolvePrimaryNumber(userData.primary_number, centralAuthInfo)
                : sanitizeContactCountryCode(userData[type])
            responseData[type] = contact?.number ? {
                ...contact,
                wa_verified: sameNumber(contact, userData[type]) ? whatsappVerification(userData, type) : null
            } : null
        }
        const relativeContacts = normalizeRelativeContacts(userData)
        responseData.relative_contacts = relativeContacts
        responseData.relative_contact = relativeContacts.find((item) => item.type === 'primary') ||
            (userData.relative_contact?.name ? userData.relative_contact : null)
        responseData.auth_status = centralAuthInfo?.status || null
        responseData.app_access_enabled = centralAuthInfo?.app_access_enabled !== false
        responseData.app_access_reason = centralAuthInfo?.app_access_reason || null
        responseData.profile_status = profileCompletionData.percentage
        responseData.phone_verification = profileCompletionData.phone_verification || null
        responseData.pro_account = userData.pro_account || []
        responseData.profile_image = sanitizeProfileImage(userData._doc.profile_image)

        if (profession) {
            responseData.current_salary = userData._doc.current_salary
            responseData.current_working_days = userData._doc.current_working_days
            responseData.current_working_time = userData._doc.current_working_time
            responseData.balance_CF = userData._doc.balance_CF
            responseData.punch_type = userData._doc.punch_type
            responseData.auto_punch_out = userData._doc.auto_punch_out
            responseData.shift_start_time = userData._doc.shift_start_time || null
            responseData.shift_end_time = userData._doc.shift_end_time || null
            responseData.join_date = userData._doc.join_date
            responseData.work_mode = userData._doc.work_mode
            responseData.e_type = userData._doc.e_type
            responseData.resign_date = userData._doc.resign_date
            responseData.deleteReason = userData._doc.deleteReason
        }

        if (!initial) {
            responseData.address = userData._doc.address
            responseData.blood_group = userData._doc.blood_group
            responseData.last_tp_changed =
                centralAuthInfo?.credential_meta?.password_changed_at ||
                centralAuthInfo?.credential_meta?.password_set_at ||
                null
            responseData.email_address = userData.email_address

        }

        return res.status(201).json(successResponse('Profile details', responseData))

    } catch (error) {
        next(error)
    }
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
                primary_number: 1,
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
                allowed_origins: '$origins_list'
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
                $project: {
                    first_name: 1, last_name: 1,
                    worker_uuid: '$uuid',
                    full_name: { $concat: ["$first_name", " ", "$last_name"] },
                    'designation._id': { $arrayElemAt: ['$desiData._id', 0] },
                    'designation.designation': { $arrayElemAt: ['$desiData.designation', 0] },
                    delete: 1,
                    deleteReason: 1,
                    createdAt: 1,
                    profile_image: {
                        small: '$profile_image.small',
                        medium: '$profile_image.medium',
                        full: '$profile_image.full',
                        updated_at: '$profile_image.updated_at',
                    },
                    pro_account: {
                        $gt: [
                            {
                                $size: {
                                    $filter: {
                                        input: { $ifNull: ["$pro_account", []] },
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
                $match: {
                    origins_list: { $in: origins?.split(',') || [] }
                }
            },
            {
                $project: {
                    full_name: { $concat: ["$first_name", " ", "$last_name"] },
                    worker_uuid: '$uuid',
                    origins: '$origins_list'
                }
            }
        ])

        res.status(201).json(successResponse('Staff account list', workers))

    } catch (error) {
        next(error)
    }
}

//*v2
const sanitizeProfileImage = (profileImage) => {
    if (!profileImage || typeof profileImage !== 'object') return null
    return {
        small: profileImage.small || null,
        medium: profileImage.medium || null,
        full: profileImage.full || null,
        updated_at: profileImage.updated_at || null,
    }
}

const { getWorkerAppUpdatePolicy } = require('../helpers/app-version-helper')

const getInitialAccountInfo = async (req, res, next) => {
    try {
        const acc_id = req.query.accId || req.user.acc_id
        const dvc_id = req.user.dvc_id || null

        if (!acc_id) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const userInfo = await StaffModel.findOne({ _id: new ObjectId(acc_id) }).populate('designation', 'designation')
        if (!userInfo || userInfo.delete) return res.status(404).json(errorResponse('Invalid account Id', 404))
        const profileCompletionData = await staffServices.staffDataVerificationStatus(acc_id)

        const responseObj = {
            acc_id: acc_id,
            worker_uuid: userInfo.uuid || null,
            dvc_id: dvc_id || null,
            first_name: userInfo._doc.first_name,
            last_name: userInfo._doc.last_name,
            dob: userInfo._doc.dob,
            join_date: userInfo._doc.join_date || null,
            sid: userInfo._doc.sid,
            designation: userInfo._doc.designation.designation,
            designation_id: userInfo._doc.designation._id,
            punch_type: userInfo._doc.punch_type,
            auto_punch_out: userInfo._doc.auto_punch_out || null,
            shift_start_time: userInfo._doc.shift_start_time || null,
            shift_end_time: userInfo._doc.shift_end_time || null,
            delete: userInfo._doc.delete || false,
            allowed_origins: userInfo.origins_list || [],
            pro_account: userInfo.pro_account || [],
            profile_status: profileCompletionData?.percentage || 0,
            phone_verification: profileCompletionData?.phone_verification || null,
            profile_image: sanitizeProfileImage(userInfo._doc.profile_image),
            app_update: getWorkerAppUpdatePolicy()
        }

        res.status(201).json(successResponse('Account initial info', responseObj))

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

        const primary = parseStaffPhone(primary_number)
        const secondary = req.body.secondary_number?.number ? parseStaffPhone(req.body.secondary_number) : null
        const official = req.body.official_number?.number ? parseStaffPhone(req.body.official_number) : null
        if (!primary || (req.body.secondary_number?.number && !secondary) || (req.body.official_number?.number && !official)) {
            return res.status(400).json(errorResponse('Enter a valid mobile number', 400))
        }
        if (sameNumber(primary, secondary)) {
            return res.status(400).json(errorResponse('The primary and secondary numbers cannot be the same', 400))
        }
        const { country_code: primaryCc, number: primaryMobile } = primary
        const parsedRelatives = parseRelativeContacts(req.body.relative_contacts, req.body.relative_contact)
        if (parsedRelatives.error) {
            return res.status(400).json(errorResponse(parsedRelatives.error, 400))
        }
        const primaryRelative = parsedRelatives.contacts.find((item) => item.type === 'primary') || null

        if (!centralAuthService.isCentralAuthEnabled()) return res.status(503).json(errorResponse('Central Auth is required to create workers', 503))
        const existingUser = await findStaffByPrimaryNumber(primaryCc, primaryMobile)
        if (existingUser && (existingUser.central_auth_linked_at || existingUser.first_name !== first_name ||
            existingUser.last_name !== last_name || existingUser.dob !== dob ||
            String(existingUser.designation) !== String(designation))) {
            return res.status(409).json(errorResponse('This Primary number already exists', 409))
        }

        // work time convert
        const timeSplit = req.body.current_working_time.split(':')
        const current_working_time = (timeSplit[0] * 3600) + (timeSplit[1] * 60)

        // sid create: AWS + join year + 3-digit unique index (AdminModel: Staff -> last_sid)
        const parsedJoinYear = req.body.join_date ? new Date(req.body.join_date).getFullYear() : NaN
        const sidYear = Number.isNaN(parsedJoinYear) ? new Date().getFullYear() : parsedJoinYear
        const sid = existingUser?.sid || `AWS${sidYear}${String(await findLastNumber('last_sid')).padStart(3, '0')}`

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
            primary_number: { ...primary, verified: null, wa_verified: null },
            ...(parsedRelatives.contacts.length ? { relative_contacts: parsedRelatives.contacts } : {}),
            ...(primaryRelative ? { relative_contact: primaryRelative } : {}),
            secondary_number: secondary ? { ...secondary, verified: null, wa_verified: null } : undefined,
            official_number: official ? { ...official, verified: null, wa_verified: null } : undefined,
            join_date: req.body.join_date || '',
            work_mode: req.body.work_mode || '',
            e_type: req.body.e_type || '',
            email_address: req.body.email_id ? { mail: req.body.email_id } : undefined
        }
        const staffData = existingUser || await StaffModel.create(staffObj)

        if (staffData) {
            //update Designation
            const addDesignation = await DesignationModel.findOneAndUpdate(
                { _id: designation },
                { $addToSet: { name: staffData._id } },
                { new: true }
            );

            if (!addDesignation) {
                if (!existingUser) await StaffModel.deleteOne({ _id: staffData._id })
                return res.status(409).json(errorResponse('Invalid designation Id'))
            }

            let centralAccount = null
            try {
                const appAccessEnabled = false
                centralAccount = await centralAuthService.provisionWorkerAccount({
                    workerUuid: staffData.uuid,
                    countryCode: primaryCc,
                    mobileNumber: primaryMobile,
                    channel: req.body.otp_channel || 'SMS',
                    appAccessEnabled,
                    timetrackAccId: staffData._id,
                    staffSid: sid,
                    actorId: req.user?.worker_uuid || req.user?.acc_id || 'timetrack-hr',
                    idempotencyKey: `tt-acc-${staffData._id}`
                })
            } catch (authErr) {
                // Keep the same worker identity if Central Auth may have saved the account.
                if (!existingUser && [400, 409].includes(authErr.statusCode)) {
                    await Promise.all([
                        StaffModel.deleteOne({ _id: staffData._id, central_auth_linked_at: { $exists: false } }),
                        DesignationModel.updateOne({ _id: designation }, { $pull: { name: staffData._id } })
                    ])
                }
                return res.status(authErr.statusCode || 502).json(
                    errorResponse(authErr.message || 'Central Auth provisioning failed', authErr.statusCode || 502)
                )
            }


            if (centralAccount?.worker_uuid !== staffData.uuid) {
                return res.status(502).json(errorResponse('Central Auth did not confirm the worker identity', 502))
            }
            await StaffModel.updateOne({ _id: staffData._id }, { $set: { central_auth_linked_at: new Date() } })
            return res.status(201).json(successResponse('Account created', {
                acc_id: staffData._id,
                sid,
                worker_uuid: staffData.uuid,
                auth_status: centralAccount?.status || 'PENDING',
                app_access_enabled: centralAccount?.app_access_enabled !== false
            }))

        } else {
            throw Error('Unknown error')
        }

    } catch (error) {
        next(error)
    }
}

const adminUpdateWorkerInfo = async (req, res, next) => {
    try {
        const _id = req.params.accId
        let { first_name, last_name, gender, dob, designation_id, sid,
            current_salary, current_working_days, current_working_time } = req.body

        if (!_id || !first_name || !last_name || !gender || !designation_id || !dob || !current_working_time || !sid) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const timeSplit = current_working_time.split(':')
        current_working_time = (timeSplit[0] * 3600) + (timeSplit[1] * 60)

        const staff = await StaffModel.findOne({ _id: new ObjectId(_id), delete: { $ne: true } })
        if (!staff) return res.status(404).json(errorResponse('Invalid account Id', 404))

        const contactUpdates = {}
        if (Object.hasOwn(req.body, 'email_address')) {
            const mail = req.body.email_address?.mail ?? ''
            if (typeof mail !== 'string' || (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail.trim()))) {
                return res.status(400).json(errorResponse('Enter a valid email address', 400))
            }
            if (mail.trim() !== (staff.email_address?.mail || '')) {
                contactUpdates.email_address = { mail: mail.trim(), verified: null }
            }
        }

        // Update in StaffData DB
        const updated = await StaffModel.updateOne({ _id, delete: { $ne: true }, updatedAt: staff.updatedAt }, {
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
                'address.country': req.body.country,
                current_salary,
                current_working_days,
                current_working_time,
                join_date: req.body.join_date,
                work_mode: req.body.work_mode,
                e_type: req.body.e_type,
                blood_group: req.body.blood_group,
                ...contactUpdates
            }
        })
        if (!updated.matchedCount) {
            return res.status(409).json(errorResponse('Worker details changed. Reload and try again.', 409))
        }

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

        if (contactUpdates.email_address && staff.uuid) {
            setImmediate(() => {
                sendWorkerNotification({
                    workerUuids: [staff.uuid],
                    category: 'security',
                    subType: 'contact_changed',
                    title: 'Email address updated',
                    body: 'An administrator updated your email address. Please review it in your profile.',
                    route: 'profile_email',
                    targetId: String(staff._id),
                    actorType: 'STAFF',
                    actorId: req.user?.worker_uuid || req.user?.acc_id || null,
                });
            });
        }

        res.status(201).json(successResponse('Profile updated', contactUpdates))

    } catch (error) {
        next(error)
    }
}

const adminUpdateWorkerMobileNumbers = async (req, res, next) => {
    try {
        const filter = { _id: req.params.accId, delete: { $ne: true } }
        const staff = await StaffModel.findOne(filter).lean()
        if (!staff) return res.status(404).json(errorResponse('Invalid account Id', 404))

        const changes = {}
        for (const type of ['secondary_number', 'official_number']) {
            if (!Object.hasOwn(req.body || {}, type)) continue
            const supplied = req.body[type]
            const phone = supplied === null ? null : parseStaffPhone(supplied)
            if (supplied !== null && !phone) return res.status(400).json(errorResponse('Enter a valid mobile number', 400))
            if (type === 'secondary_number' && sameNumber(phone, staff.primary_number)) {
                return res.status(400).json(errorResponse('The primary and secondary numbers cannot be the same', 400))
            }
            if (sameNumber(phone, staff[type]) || (!phone && !staff[type]?.number)) continue
            changes[type] = phone ? { ...phone, verified: null, wa_verified: null } : null
        }
        if (Object.keys(changes).length) {
            const result = await StaffModel.updateOne({ ...filter, updatedAt: staff.updatedAt }, { $set: changes })
            if (!result.matchedCount) {
                return res.status(409).json(errorResponse('Worker details changed. Reload and try again.', 409))
            }
            if (staff.uuid) {
                const changedLabels = Object.keys(changes).map((key) =>
                    key === 'secondary_number' ? 'secondary number' : 'official number'
                );
                const labelText = changedLabels.join(' and ');
                setImmediate(() => {
                    sendWorkerNotification({
                        workerUuids: [staff.uuid],
                        category: 'security',
                        subType: 'contact_changed',
                        title: 'Contact number updated',
                        body: `An administrator updated your ${labelText}. Please open your profile to verify it.`,
                        route: 'profile_contacts',
                        targetId: String(staff._id),
                        actorType: 'STAFF',
                        actorId: req.user?.worker_uuid || req.user?.acc_id || null,
                    });
                });
            }
        }
        return res.status(200).json(successResponse('Mobile numbers updated', changes, 200))
    } catch (error) {
        return next(error)
    }
}

const adminUpdateWorkerRelative = async (req, res, next) => {
    try {
        const relative = parseRelativeContact(req.body)
        if (!relative) {
            return res.status(400).json(errorResponse('Enter full name, relationship, and a valid mobile number', 400))
        }
        const staff = await StaffModel.findOne(
            { _id: req.params.accId, delete: { $ne: true } },
            'relative_contact relative_contacts'
        )
        if (!staff) return res.status(404).json(errorResponse('Invalid account Id', 404))

        const existing = normalizeRelativeContacts(staff).filter((item) => item.type !== relative.type)
        const updatedContacts = [
            ...existing,
            relative
        ].sort((a, b) => (a.type === 'primary' ? -1 : b.type === 'primary' ? 1 : 0))
        const primaryRelative = updatedContacts.find((item) => item.type === 'primary') || null

        const updateFields = { relative_contacts: updatedContacts }
        if (primaryRelative) updateFields.relative_contact = primaryRelative

        await StaffModel.updateOne(
            { _id: req.params.accId, delete: { $ne: true } },
            { $set: updateFields }
        )
        return res.status(200).json(successResponse('Relative contact saved', {
            relative_contacts: updatedContacts,
            relative_contact: primaryRelative
        }, 200))
    } catch (error) {
        return next(error)
    }
}

const adminUpdateWorkerAppAccess = async (req, res, next) => {
    try {
        const { app_access_enabled, reason = null } = req.body || {}
        if (typeof app_access_enabled !== 'boolean') {
            return res.status(400).json(errorResponse('app_access_enabled boolean is required', 400))
        }
        const normalizedReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 256) : null
        if (!app_access_enabled && !normalizedReason) {
            return res.status(400).json(errorResponse('Please select a reason for disabling app access', 400))
        }
        const worker = await StaffModel.findOne({ _id: req.params.accId, delete: { $ne: true } }, 'uuid').lean()
        if (!worker?.uuid) return res.status(404).json(errorResponse('Linked worker account not found', 404))

        if (app_access_enabled) {
            const verification = await staffServices.staffDataVerificationStatus(req.params.accId)
            if ((verification?.percentage || 0) < 100) {
                return res.status(400).json(
                    errorResponse(
                        `Complete 100% of the staff profile verification (currently ${verification?.percentage || 0}%) before enabling app access`,
                        400
                    )
                )
            }
        }

        const result = await centralAuthService.updateWorkerAppAccess({
            workerUuid: worker.uuid,
            appAccessEnabled: app_access_enabled,
            reason: app_access_enabled ? null : normalizedReason,
            actorId: req.user.worker_uuid || req.user.acc_id
        })
        return res.status(200).json(successResponse(
            app_access_enabled ? 'Worker app access enabled' : 'Worker app access disabled',
            {
                auth_status: result.status,
                app_access_enabled: result.app_access_enabled,
                app_access_reason: app_access_enabled ? null : normalizedReason,
                needs_activation: Boolean(result.needs_activation),
                revoked_sessions_count: result.revoked_sessions_count
            },
            200
        ))
    } catch (error) {
        return next(error)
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

        const linkedWorkerUuid = staffData.uuid
        if (!linkedWorkerUuid || !centralAuthService.isCentralAuthEnabled()) {
            return res.status(503).json(errorResponse('Central Auth is required to disable workers', 503))
        }

        // Disable in Central Auth first so all active Web & Android sessions are immediately revoked
        await centralAuthService.updateWorkerAuthStatus({
            workerUuid: linkedWorkerUuid,
            status: 'DISABLED',
            reason,
            actorId: req.user?.worker_uuid || req.user?.acc_id || 'timetrack-admin'
        })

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
        const { punch_type, auto_punch_out, allowed_origins, shift_start_time, shift_end_time } = req.body
        const acc_id = req.params.accId

        if (!punch_type) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const parsedShiftStart = normalizeOptionalShiftTime(shift_start_time)
        const parsedShiftEnd = normalizeOptionalShiftTime(shift_end_time)
        if (parsedShiftStart === false || parsedShiftEnd === false) {
            return res.status(400).json(errorResponse('Shift times must use 24-hour HH:mm format', 400))
        }

        const setFields = {
            punch_type,
            auto_punch_out: punch_type !== 'scanner' ? auto_punch_out : null,
            origins_list: allowed_origins
        }
        if (parsedShiftStart !== undefined) setFields.shift_start_time = parsedShiftStart
        if (parsedShiftEnd !== undefined) setFields.shift_end_time = parsedShiftEnd

        // Update in Data
        const updateData = await StaffModel.updateOne({ _id: new ObjectId(acc_id), delete: { $ne: true } }, {
            $set: setFields
        })

        if (!updateData.matchedCount) {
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

        const data = await StaffModel.aggregate([
            {
                $match: {
                    delete: { $ne: true },
                    origins_list: { $in: origins }
                }
            },
            {
                $lookup: {
                    from: 'staff_works_details',
                    let: { dateField: today, accIdField: '$_id' },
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
                    let: { dateField: today, accIdField: '$_id' },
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
                    from: "existing_designations",
                    localField: 'designation',
                    foreignField: '_id',
                    as: 'designationData'
                }
            },
            {
                $project: {
                    acc_id: '$_id',
                    worker_uuid: '$uuid',
                    first_name: 1,
                    last_name: 1,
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

        //? Verify
        // id is correct
        if (!userData) {
            return res.status(404).json(errorResponse('Invalid worker id', 404))
        }

        // already pro account
        if (userData.pro_account?.some((account) => account.origin === 'ttcr')) {
            return res.status(400).json(errorResponse('This is already pro account', 400))
        }

        const obj = {
            primary_number: 'ok',
            whatsapp_number: 'ok',
            s_write_access: 'ok',
            e_type: 'ok'
        }

        const centralInfo = userData.uuid ? await centralAuthService.getWorkerAuthDetails(userData.uuid) : null
        if (!centralInfo || centralInfo.status !== 'ACTIVE' || !centralInfo.mobile_verified_at) {
            obj.primary_number = 'Primary number not verified'
        }

        // whatsapp number checkup
        if (!whatsappRecipient(userData)) {
            obj.whatsapp_number = 'No mobile number is verified on WhatsApp'
        }
        // write access checkup
        if (!userData.origins_list?.includes('ttcr_stfAcc_write')) {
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
        await StaffModel.updateOne({ _id: worker_id, delete: { $ne: true }, 'pro_account.origin': { $ne: 'ttcr' } }, {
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
        const list = await StaffModel.aggregate([
            {
                $match: {
                    delete: { $ne: true },
                    'pro_account.0': { $exists: true }
                }
            },
            {
                $project: {
                    acc_id: '$_id',
                    full_name: { $concat: ['$first_name', ' ', '$last_name'] },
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
        const staff = await StaffModel.findById(worker_id)
        const pro = staff?.pro_account || []

        if (!pro?.filter((a) => a.origin === origin)?.[0]) {
            return res.status(404).json(errorResponse('Invalid pro account', 404))
        }

        // deactivate
        await StaffModel.updateOne({ _id: worker_id }, {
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

        const staffList = await StaffModel.aggregate([
            {
                $match: {
                    delete: { $ne: true },
                    origins_list: {
                        $elemMatch: { $regex: regexText, $options: "i" }  // Case-insensitive match for origin prefix
                    }
                }
            },
            {
                $lookup: {
                    from: 'designations',
                    localField: 'designation',
                    foreignField: '_id',
                    as: 'designationData'
                }
            },
            {
                $project: {
                    staff_id: '$_id',
                    sid: '$sid',
                    full_name: { $concat: ['$first_name', ' ', '$last_name'] },
                    designation: { $arrayElemAt: ['$designationData.designation', 0] },
                    allowed_origins: '$origins_list'
                }
            }
        ])

        res.status(200).json(successResponse('Staff list base origin list', staffList, 200))

    } catch (error) {
        next(error)
    }
}

const getAllStaffOriginsSummary = async (req, res, next) => {
    try {
        const staffList = await StaffModel.aggregate([
            {
                $match: {
                    delete: { $ne: true }
                }
            },
            {
                $lookup: {
                    from: 'designations',
                    localField: 'designation',
                    foreignField: '_id',
                    as: 'designationData'
                }
            },
            {
                $project: {
                    staff_id: '$_id',
                    sid: '$sid',
                    full_name: { $concat: ['$first_name', ' ', '$last_name'] },
                    designation: { $arrayElemAt: ['$designationData.designation', 0] },
                    allowed_origins: { $ifNull: ['$origins_list', []] }
                }
            },
            {
                $sort: { full_name: 1 }
            }
        ])

        res.status(200).json(successResponse('All staff origins summary', staffList, 200))
    } catch (error) {
        next(error)
    }
}

const updateStaffOriginAccess = async (req, res, next) => {
    try {
        const { origin_id, accId } = req.params
        const { add_origins = [], remove_origins = [] } = req.body

        if (!accId || !origin_id) {
            return res.status(400).json(errorResponse('Account ID and origin ID are required', 400))
        }

        const caller = await StaffModel.findOne(
            { _id: new ObjectId(req.user.acc_id), delete: { $ne: true } },
            'origins_list'
        ).lean()
        const callerOrigins = Array.isArray(caller?.origins_list) ? caller.origins_list : []
        const callerHasDvur = callerOrigins.some((key) => String(key || '').startsWith('dvur'))

        const normalizedRemove = (Array.isArray(remove_origins) ? remove_origins : [])
            .map((key) => String(key || '').trim())
            .filter(Boolean)
        const normalizedAdd = (Array.isArray(add_origins) ? add_origins : [])
            .map((key) => String(key || '').trim())
            .filter(Boolean)

        const touchesDvur = origin_id === 'dvur' ||
            normalizedRemove.some((key) => key.startsWith('dvur')) ||
            normalizedAdd.some((key) => key.startsWith('dvur'))

        if (touchesDvur && !callerHasDvur) {
            return res.status(403).json(errorResponse('Developer access (dvur) is required to modify developer permissions', 403))
        }

        const staff = await StaffModel.findOne({ _id: new ObjectId(accId), delete: { $ne: true } })
        if (!staff) {
            return res.status(404).json(errorResponse('Staff account not found', 404))
        }

        const currentOrigins = Array.isArray(staff.origins_list) ? staff.origins_list : []
        if (!callerHasDvur && currentOrigins.includes('dvur_backup_read') && String(staff._id) !== String(req.user?.acc_id)) {
            return res.status(403).json(errorResponse('Cannot modify origin access for a developer account', 403))
        }

        const removeSet = new Set(
            normalizedRemove.filter((key) => callerHasDvur || !key.startsWith('dvur'))
        )
        const addList = normalizedAdd.filter((key) => callerHasDvur || !key.startsWith('dvur'))

        const nextSet = new Set(currentOrigins.filter((key) => !removeSet.has(key)))
        addList.forEach((key) => nextSet.add(key))
        const nextOrigins = Array.from(nextSet)

        await StaffModel.updateOne(
            { _id: new ObjectId(accId), delete: { $ne: true } },
            { $set: { origins_list: nextOrigins } }
        )

        res.status(200).json(successResponse('Origin access updated', {
            staff_id: staff._id,
            allowed_origins: nextOrigins
        }, 200))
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

        const userData = await StaffModel.findOne({ _id: acc_id, delete: { $ne: true } })
        if (!userData) return res.status(404).json(errorResponse('Invalid account Id', 404))

        if (
            stripCountryCodePlus(userData._doc.secondary_number?.country_code) === cleanCc &&
            userData._doc.secondary_number?.number === cleanNumber
        ) {
            return res.status(400).json(
                errorResponse('The Primary and Secondary numbers cannot be the same.', 400)
            )
        }

        const duplicateAccount = await StaffModel.findOne({
            'primary_number.country_code': { $in: [cleanCc, `+${cleanCc}`] },
            'primary_number.number': cleanNumber,
            delete: { $ne: true }
        })

        if (duplicateAccount && String(duplicateAccount._id) !== String(acc_id)) {
            return res.status(409).json(
                errorResponse('This primary number is currently registered to another worker.', 409)
            )
        }

        const linkedWorkerUuid = userData.uuid
        if (!linkedWorkerUuid || !centralAuthService.isCentralAuthEnabled()) {
            return res.status(503).json(errorResponse('Central Auth is required to update the primary number', 503))
        }
        const centralWorker = await centralAuthService.updateWorkerPrimaryMobile({
            workerUuid: linkedWorkerUuid,
            countryCode: cleanCc,
            mobileNumber: cleanNumber,
            revokeSessions: true,
            reason,
            actorId: req.user?.worker_uuid || req.user?.acc_id || 'timetrack-hr'
        })

        const updatedPrimary = centralWorker?.mobile_number && staffServices.resolvePrimaryNumber(userData.primary_number, centralWorker)
        if (!updatedPrimary) return res.status(502).json(errorResponse('Central Auth did not confirm the mobile update', 502))
        updatedPrimary.wa_verified = sameNumber(updatedPrimary, userData.primary_number)
            ? whatsappVerification(userData, 'primary_number') : null
        const result = await StaffModel.updateOne(
            { _id: acc_id, delete: { $ne: true }, updatedAt: userData.updatedAt },
            { $set: { primary_number: updatedPrimary } }
        )
        if (!result.matchedCount) {
            return res.status(409).json(errorResponse('Worker data changed during the update. Retry to sync the primary number.', 409))
        }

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

const getProfileImageUploadUrls = async (req, res, next) => {
    try {
        const { accId } = req.params
        const { content_type } = req.body || {}

        if (!ObjectId.isValid(accId)) {
            return res.status(400).json(errorResponse('Invalid account Id', 400))
        }

        const staff = await StaffModel.findOne({ _id: new ObjectId(accId) }, { _id: 1, uuid: 1, delete: 1 })
        if (!staff) {
            return res.status(404).json(errorResponse('Staff account not found', 404))
        }
        if (staff.delete) {
            return res.status(400).json(errorResponse('Cannot update profile image for a resigned staff member', 400))
        }
        if (!staff.uuid) {
            return res.status(400).json(errorResponse('Worker UUID is missing for this staff account', 400))
        }

        const result = await s3ProfileImageService.generateProfileImageUploadUrls({
            staffUuid: staff.uuid,
            contentType: content_type || 'image/webp'
        })

        return res.status(200).json(successResponse('Profile image upload URLs generated', result))
    } catch (error) {
        next(error)
    }
}

const saveProfileImage = async (req, res, next) => {
    try {
        const { accId } = req.params
        const { small, medium, full, original = null } = req.body || {}

        if (!ObjectId.isValid(accId)) {
            return res.status(400).json(errorResponse('Invalid account Id', 400))
        }

        if (!small || !medium || !full) {
            return res.status(400).json(errorResponse('All image sizes (small, medium, full) are required', 400))
        }

        if (
            !s3ProfileImageService.isValidProfileImageUrl(small) ||
            !s3ProfileImageService.isValidProfileImageUrl(medium) ||
            !s3ProfileImageService.isValidProfileImageUrl(full) ||
            (original && !s3ProfileImageService.isValidProfileImageUrl(original))
        ) {
            return res.status(400).json(errorResponse('Invalid profile image URL for the configured S3 bucket', 400))
        }

        const staff = await StaffModel.findOne({ _id: new ObjectId(accId) }, { profile_image: 1, delete: 1 })
        if (!staff) {
            return res.status(404).json(errorResponse('Staff account not found', 404))
        }
        if (staff.delete) {
            return res.status(400).json(errorResponse('Cannot update profile image for a resigned staff member', 400))
        }

        const previousProfileImage = staff.profile_image || null
        const updatedAt = new Date()
        const nextProfileImage = {
            small,
            medium,
            full,
            original: original || null,
            updated_at: updatedAt
        }

        await StaffModel.updateOne(
            { _id: new ObjectId(accId) },
            { $set: { profile_image: nextProfileImage } }
        )

        if (previousProfileImage) {
            s3ProfileImageService.deleteProfileImageObjects(previousProfileImage).catch(() => {})
        }

        // Only return watermarked variants to client; keep `original` confidential
        return res.status(200).json(successResponse('Profile image updated', {
            profile_image: {
                small,
                medium,
                full,
                updated_at: updatedAt
            }
        }))
    } catch (error) {
        next(error)
    }
}

const deleteProfileImage = async (req, res, next) => {
    try {
        const { accId } = req.params

        if (!ObjectId.isValid(accId)) {
            return res.status(400).json(errorResponse('Invalid account Id', 400))
        }

        const staff = await StaffModel.findOne({ _id: new ObjectId(accId) }, { profile_image: 1 })
        if (!staff) {
            return res.status(404).json(errorResponse('Staff account not found', 404))
        }

        const previousProfileImage = staff.profile_image || null
        await StaffModel.updateOne(
            { _id: new ObjectId(accId) },
            { $set: { profile_image: { small: null, medium: null, full: null, original: null, updated_at: null } } }
        )

        if (previousProfileImage) {
            s3ProfileImageService.deleteProfileImageObjects(previousProfileImage).catch(() => {})
        }

        return res.status(200).json(successResponse('Profile image removed', { profile_image: null }))
    } catch (error) {
        next(error)
    }
}

module.exports = {
    createAccount, getAllStaffs, deleteStaffAccount, getSingeStaffInfo, checkUserActive,
    updateSettings, getInitialAccountInfo,
    adminUpdateWorkerInfo, adminUpdateWorkerPrimaryMobile, adminUpdateWorkerMobileNumbers, adminUpdateWorkerRelative,
    adminUpdateWorkerAppAccess, updateWorkerCommonData, getStaffStatusByOrigin, getProfileDataVerification,
    verifyAndAddProAccount, getAllProAccounts, deactivateProAccount, getStaffListOriginBase, getAllStaffOriginsSummary, updateStaffOriginAccess, getFilterWorkers,
    getProfileImageUploadUrls, saveProfileImage, deleteProfileImage

}
