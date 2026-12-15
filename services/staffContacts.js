const MOBILE_FIELDS = ['primary_number', 'secondary_number', 'official_number']

function dialCode(contact) {
    return String(contact?.country_code || '91').trim().replace(/^\++/, '')
}

function sameNumber(first, second) {
    return Boolean(first?.number && second?.number && dialCode(first) === dialCode(second) &&
        String(first.number) === String(second.number))
}

function whatsappVerification(staff, type) {
    return staff?.[type]?.number ? staff[type].wa_verified || null : null
}

function whatsappRecipient(staff) {
    for (const type of MOBILE_FIELDS) {
        if (whatsappVerification(staff, type)) return dialCode(staff[type]) + staff[type].number
    }
    return null
}

module.exports = { MOBILE_FIELDS, sameNumber, whatsappVerification, whatsappRecipient }
