const mongoose = require('mongoose');
const crypto = require('crypto')

const staffSchema = new mongoose.Schema(
    {
        sid: {
            type: String
        },
        uuid: {
            type: String,
            required: true,
            default: () => crypto.randomUUID()
        },
        first_name: {
            type: String,
            required: true
        },
        last_name: {
            type: String,
            required: true
        },
        gender: {
            type: String
        },
        address: {
            address: {
                type: String
            },
            place: {
                type: String
            },
            post: {
                type: String
            },
            pin_code: {
                type: String,
            },
            district: {
                type: String
            },
            state: {
                type: String
            },
            country: {
                type: String
            }
        },
        designation: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'existing_designation',
            required: true
        },
        dob: {
            type: String,
            required: true
        },
        current_salary: Number,
        current_working_days: Number,
        current_working_time: Number,
        balance_CF: Number,
        punch_type: {
            type: String,
            default: 'software'
        },
        auto_punch_out: String,
        shift_start_time: {
            type: String,
            default: null
        },
        shift_end_time: {
            type: String,
            default: null
        },
        delete: {
            type: Boolean,
            default: false
        },
        deleteReason: {
            date: Date,
            status: String,
            reason: String
        },

        //? V2 Changes
        //! V2 Delete
        origins_list: [String],
        central_auth_linked_at: Date,
        primary_number: {
            country_code: String,
            number: String,
            verified: Date,
            wa_verified: Date
        },
        relative_contact: {
            type: {
                type: String,
                enum: ['primary', 'secondary'],
                default: 'primary'
            },
            name: String,
            relationship: String,
            country_code: String,
            number: String
        },
        relative_contacts: [{
            type: {
                type: String,
                enum: ['primary', 'secondary'],
                required: true
            },
            name: {
                type: String,
                required: true
            },
            relationship: String,
            country_code: {
                type: String,
                required: true
            },
            number: {
                type: String,
                required: true
            }
        }],
        pro_account: [{
            origin: String,
            assign_date: Date
        }],
        contact2: {
            type: String
        }, // for delete
        // contact2, whatsapp, origins_list, password, user_name, contact1, email_id


        //* V2 Add
        secondary_number: {
            wa_verified: Date,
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
        official_number: {
            wa_verified: Date,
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
        join_date: {
            type: String
        },
        resign_date: {
            type: String
        },
        work_mode: {
            type: String
        },
        e_type: {
            type: String
        },
        blood_group: {
            type: String
        },
        email_address: {
            mail: {
                type: String
            },
            verified: {
                type: Date
            }
        },
        profile_image: {
            small: {
                type: String,
                default: null
            },
            medium: {
                type: String,
                default: null
            },
            full: {
                type: String,
                default: null
            },
            original: {
                type: String,
                default: null
            },
            updated_at: {
                type: Date,
                default: null
            }
        }
    },
    {
        timestamps: true
    })

staffSchema.index({ uuid: 1 }, { unique: true })
staffSchema.index({ 'primary_number.country_code': 1, 'primary_number.number': 1, delete: 1 })

const StaffModel = mongoose.model('staff_data', staffSchema)
module.exports = StaffModel
