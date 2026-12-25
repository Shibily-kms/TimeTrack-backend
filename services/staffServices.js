const { YYYYMMDDFormat } = require('../helpers/dateUtils')
const StaffModel = require('../models/staff-model')
const communicationService = require('./communication_services')
const centralAuthService = require('./central_auth_services')
const { whatsappRecipient, sameNumber } = require('./staffContacts')


const normalizeCountryCode = (countryCode, fallback = '91') => {
    const clean = String(countryCode || fallback)
        .trim()
        .replace(/^\++/, '')
        .replace(/\D/g, '');
    return clean || fallback;
};

module.exports.normalizeCountryCode = normalizeCountryCode;

module.exports.findStaffByPrimaryNumber = async (countryCode, mobileNumber) => {
    try {
        const cleanCc = normalizeCountryCode(countryCode, '91')
        const cleanMobile = String(mobileNumber || '').trim().replace(/\D/g, '')
        const userData = await StaffModel.findOne({
            'primary_number.country_code': { $in: [cleanCc, `+${cleanCc}`] },
            'primary_number.number': cleanMobile,
            delete: { $ne: true }

        })

        return userData

    } catch (error) {
        throw error
    }
}

module.exports.resolvePrimaryNumber = (staffNumber, centralWorker) => {
    const phone = centralWorker?.mobile_number
        ? {
            country_code: normalizeCountryCode(centralWorker.country_code),
            number: centralWorker.mobile_number
        }
        : staffNumber?.number && {
            country_code: normalizeCountryCode(staffNumber.country_code),
            number: staffNumber.number
        }
    if (!phone) return null
    return { ...phone, verified: sameNumber(phone, staffNumber) ? staffNumber.verified || null : null }
}

module.exports.staffDataVerificationStatus = async (acc_id) => {
    try {

        // HR 100% Profile Completion Checklist (21 fields)
        // Excludes SMS/WhatsApp verification, password_update, and number_of_sessions.
        const fieldsToValidate = [
            { key: 'first_name', error: 'First name is missing' },
            { key: 'last_name', error: 'Last name is missing' },
            { key: 'dob', error: 'Date of birth is missing' },
            { key: 'gender', error: 'Gender is missing' },
            { key: 'blood_group', error: 'Blood group is missing' },
            { key: 'primary_number', error: 'Primary number is missing' },
            { key: 'email_address', error: 'Email address is missing' },
            { key: 'emergency_contact', error: 'At least one emergency contact is required' },
            { key: 'address', error: 'Address is missing' },
            { key: 'place', error: 'Place is missing' },
            { key: 'pin_code', error: 'Pin / Zip Code is missing' },
            { key: 'district', error: 'District is missing' },
            { key: 'state', error: 'State is missing' },
            { key: 'designation', error: 'Designation is missing' },
            { key: 'sid', error: 'Staff ID is missing' },
            { key: 'salary', error: 'Monthly salary is missing' },
            { key: 'working_days', error: 'Working days must be between 1 and 31' },
            { key: 'working_time', error: 'Working time must be greater than 00:00' },
            { key: 'join_date', error: 'Join date is missing' },
            { key: 'work_mode', error: 'Work model is missing' },
            { key: 'e_type', error: 'Employee type is missing' },
        ];

        const staffData = await StaffModel.findOne({ _id: acc_id })
        const linkedWorkerUuid = staffData?.uuid

        let centralAuthInfo = null
        if (linkedWorkerUuid && centralAuthService.isCentralAuthEnabled()) {
            centralAuthInfo = await centralAuthService.getWorkerAuthDetails(linkedWorkerUuid)
        }

        const total = fieldsToValidate.length
        let completed = 0, pending = 0, percentage = 0, report = {}

        const primaryNumber = module.exports.resolvePrimaryNumber(staffData?.primary_number, centralAuthInfo)
        const hasValidRelativeContact =
            (Array.isArray(staffData?.relative_contacts) && staffData.relative_contacts.some((c) => c?.name?.trim() && c?.number?.trim())) ||
            Boolean(staffData?.relative_contact?.name?.trim() && staffData?.relative_contact?.number?.trim())

        const workingDaysNum = Number(staffData?.current_working_days)
        const hasValidWorkingDays = Number.isFinite(workingDaysNum) && workingDaysNum >= 1 && workingDaysNum <= 31

        const workingTimeNum = Number(staffData?.current_working_time)
        const hasValidWorkingTime = Number.isFinite(workingTimeNum) && workingTimeNum > 0

        const salaryNum = Number(staffData?.current_salary)
        const hasValidSalary = staffData?.current_salary !== null && staffData?.current_salary !== undefined && Number.isFinite(salaryNum) && salaryNum >= 0

        const dataObj = {
            first_name: staffData?.first_name?.trim() || null,
            last_name: staffData?.last_name?.trim() || null,
            dob: staffData?.dob || null,
            gender: staffData?.gender || null,
            blood_group: staffData?.blood_group || null,
            primary_number: primaryNumber?.number || null,
            email_address: staffData?.email_address?.mail?.trim() || null,
            emergency_contact: hasValidRelativeContact,
            address: staffData?.address?.address?.trim() || null,
            place: staffData?.address?.place?.trim() || null,
            pin_code: staffData?.address?.pin_code?.trim() || null,
            district: staffData?.address?.district?.trim() || null,
            state: staffData?.address?.state?.trim() || null,
            designation: staffData?.designation || null,
            sid: staffData?.sid?.trim() || null,
            salary: hasValidSalary,
            working_days: hasValidWorkingDays,
            working_time: hasValidWorkingTime,
            join_date: staffData?.join_date || null,
            work_mode: staffData?.work_mode || null,
            e_type: staffData?.e_type || null,
        }

        fieldsToValidate.forEach(({ key, error }) => {
            if (dataObj?.[key]) {
                completed++;
                report[key] = 'Ok';
            } else {
                pending++;
                report[key] = error;
            }
        });

        percentage = Math.floor((completed / total) * 100)

        // Separate user-side phone verification summary (SMS + WhatsApp OTP)
        const secondaryPresent = Boolean(staffData?.secondary_number?.number)
        const officialPresent = Boolean(staffData?.official_number?.number)
        const primaryStatus = {
            present: Boolean(primaryNumber?.number),
            number: primaryNumber?.number || null,
            country_code: primaryNumber?.country_code || '91',
            sms_verified: Boolean(primaryNumber?.verified),
            wa_verified: Boolean(
                sameNumber(primaryNumber, staffData?.primary_number)
                    ? staffData?.primary_number?.wa_verified
                    : null
            ),
        }
        const secondaryStatus = {
            present: secondaryPresent,
            number: secondaryPresent ? staffData.secondary_number.number : null,
            country_code: staffData?.secondary_number?.country_code || '91',
            sms_verified: secondaryPresent ? Boolean(staffData.secondary_number.verified) : false,
            wa_verified: secondaryPresent ? Boolean(staffData.secondary_number.wa_verified) : false,
        }
        const officialStatus = {
            present: officialPresent,
            number: officialPresent ? staffData.official_number.number : null,
            country_code: staffData?.official_number?.country_code || '91',
            sms_verified: officialPresent ? Boolean(staffData.official_number.verified) : false,
            wa_verified: officialPresent ? Boolean(staffData.official_number.wa_verified) : false,
        }

        const primaryVerified = primaryStatus.present && primaryStatus.sms_verified && primaryStatus.wa_verified
        const secondaryVerified = !secondaryStatus.present || (secondaryStatus.sms_verified && secondaryStatus.wa_verified)
        const officialVerified = !officialStatus.present || (officialStatus.sms_verified && officialStatus.wa_verified)

        const pendingItems = []
        if (primaryStatus.present && !primaryStatus.sms_verified) pendingItems.push('primary_sms')
        if (primaryStatus.present && !primaryStatus.wa_verified) pendingItems.push('primary_whatsapp')
        if (secondaryStatus.present && !secondaryStatus.sms_verified) pendingItems.push('secondary_sms')
        if (secondaryStatus.present && !secondaryStatus.wa_verified) pendingItems.push('secondary_whatsapp')
        if (officialStatus.present && !officialStatus.sms_verified) pendingItems.push('official_sms')
        if (officialStatus.present && !officialStatus.wa_verified) pendingItems.push('official_whatsapp')

        const phone_verification = {
            primary_number: primaryStatus,
            secondary_number: secondaryStatus,
            official_number: officialStatus,
            primary_verified: primaryVerified,
            all_verified: primaryVerified && secondaryVerified && officialVerified,
            pending_items: pendingItems,
        }

        // Backward-compatible legacy report flags for existing callers
        report.pn_verification = primaryStatus.sms_verified ? 'Ok' : 'Primary number SMS verification not completed'
        report.mobile_whatsapp_verification = whatsappRecipient(staffData) ? 'Ok' : 'Verify one of your saved mobile numbers on WhatsApp'
        report.password_update = centralAuthInfo?.credential_meta?.has_password ? 'Ok' : 'Password security is weak'
        report.number_of_sessions = (centralAuthInfo?.active_sessions_count || 0) > 4
            ? 'Your account has exceeded 4 active sessions.'
            : 'Ok'

        return { completed, pending, total, percentage, report, phone_verification }

    } catch (error) {
        throw error
    }
}

module.exports.autoWhatsappMessageToStaff = async () => {
    try {
        const allStaff = await StaffModel.find({ delete: { $ne: true } })

        allStaff?.map(async (staff) => {

            const whatsapp_number = whatsappRecipient(staff)
            if (!whatsapp_number) return
            const getRandomNumber = Math.floor(Math.random() * 3) + 1
            const staffName = `${staff?.first_name} ${staff?.last_name}`
            const years = new Date().getFullYear() - new Date(staff?.join_date).getFullYear()


            // date of birth
            if (new Date(staff?.dob).getDate() === new Date().getDate() &&
                new Date(staff?.dob).getMonth() === new Date().getMonth()) {

                await communicationService.sendWhatsappMessage({
                    senderPhoneNumberId: process.env.WA_CLOUD_API_PHONE_NUMBER_ID,
                    to: { phone_number: whatsapp_number },
                    type: "template",
                    content: {
                        template: {
                            name: `staff_hbd_wish_${getRandomNumber || 1}`,
                            language: {
                                code: "en"
                            },
                            components: [
                                {
                                    "type": "body",
                                    "parameters": [
                                        {
                                            "type": "text",
                                            "text": staffName
                                        }
                                    ]
                                }
                            ]
                        }
                    }
                })
            }

            // join date
            if (new Date(staff?.join_date).getDate() === new Date().getDate() &&
                new Date(staff?.join_date).getMonth() === new Date().getMonth() &&
                years > 0) {

                await communicationService.sendWhatsappMessage({
                    senderPhoneNumberId: process.env.WA_CLOUD_API_PHONE_NUMBER_ID,
                    to: { phone_number: whatsapp_number },
                    type: "template",
                    content: {
                        template: {
                            name: `staff_works_wish_${getRandomNumber || 1}`,
                            language: {
                                code: "en"
                            },
                            components: [
                                {
                                    "type": "body",
                                    "parameters": [
                                        {
                                            "type": "text",
                                            "text": years === 1 ? years + 'st' : years === 2 ? years + 'nd' :
                                                years === 3 ? years + 'rd' : years + "th"
                                        },
                                        {
                                            "type": "text",
                                            "text": staffName
                                        }
                                    ]
                                }
                            ]
                        }
                    }
                })
            }
        })

    } catch (error) {
        throw error
    }
}
