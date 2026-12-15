const mongoose = require('mongoose')

const schema = new mongoose.Schema({
    _id: String,
    challenge_id: String,
    type: String,
    channel: String,
    country_code: String,
    number: String,
    code_hash: String,
    attempts: Number,
    resend_at: Date,
    expires_at: Date,
    consumed: Boolean
}, { versionKey: false })

schema.index({ expires_at: 1 }, { expireAfterSeconds: 0 })

module.exports = mongoose.model('staff_contact_verification', schema)
