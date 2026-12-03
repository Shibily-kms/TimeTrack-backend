const mongoose = require('mongoose');

const staffSchema = new mongoose.Schema(
    {
        acc_id: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'staff_data',
            required: true
        },
        worker_uuid: {
            type: String,
            required: true
        },
        auth_provider: {
            type: String,
            enum: ['LEGACY', 'CENTRAL_AUTH'],
            default: 'CENTRAL_AUTH'
        },
        primary_number: {
            country_code: {
                type: String
            },
            number: {
                type: String
            },
            sms: {
                type: Date
            },
            verified: {
                type: Date
            }
        },
        pro_account: [{
            origin: {
                type: String
            },
            assign_date: {
                type: Date
            }
        }],
        email_address: {
            mail: {
                type: String
            },
            verified: {
                type: Date
            }
        },
        allowed_origins: [{
            type: String
        }],
        text_password: {
            type: String,
            required: false,
            default: null
        },
        last_tp_changed: {
            type: Date
        },
        otp_v: {
            password: {
                type: String
            },
            otp_createdAt: {
                type: Date
            },
            otp_expireAt: {
                type: Date
            },
            send_attempt: {
                type: Number
            },
            verify_attempt: {
                type: Number
            }
        },
        two_step_auth: {
            mobile_number: {
                country_code: {
                    type: String
                },
                number: {
                    type: String
                },
                verified: {
                    type: Date
                }
            }
        },
        dropped_account: {
            type: Boolean,
            default: false
        }
    },
    {
        timestamps: true
    })

staffSchema.index({ acc_id: 1 }, { unique: true })
staffSchema.index({ worker_uuid: 1 }, { unique: true, sparse: true })

const StaffAccountModel = mongoose.model('staff_account', staffSchema)
module.exports = StaffAccountModel