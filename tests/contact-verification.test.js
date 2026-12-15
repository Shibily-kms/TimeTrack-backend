const assert = require('node:assert/strict')
const { test } = require('node:test')
const axios = require('axios')
const Staff = require('../models/staff-model')
const Challenge = require('../models/contact-verification')
const controller = require('../controllers/contact-verification-controller')
const { whatsappRecipient, whatsappVerification } = require('../services/staffContacts')
const { createAccount, adminUpdateWorkerMobileNumbers, getSingeStaffInfo } = require('../controllers/staff-controllers')
const staffServices = require('../services/staffServices')
const { resolvePrimaryNumber } = staffServices

test('SMS and WhatsApp use independent challenges and set only their own date fields', async (t) => {
    const overrides = {
        CONTACT_OTP_SECRET: 'isolated-contact-verification-test-secret',
        SMS_API_KEY: 'test', SMS_SENDER_ID_1: 'test', SMS_ENT_ID: 'test', SMS_OTP_TEMP: 'test'
    }
    const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]))
    Object.assign(process.env, overrides)
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    })

    const challenges = new Map()
    let whatsappCode
    let smsCode
    const response = { lean: async () => ({ official_number: { country_code: '91', number: '9876500002' } }) }
    t.mock.method(Staff, 'findOne', () => response)
    const saveContact = t.mock.method(Staff, 'updateOne', async () => ({ matchedCount: 1 }))
    t.mock.method(Challenge, 'updateOne', async (filter, update) => {
        const challenge = challenges.get(filter._id)
        if (!challenge) {
            challenges.set(filter._id, { _id: filter._id, ...update.$set })
            return { modifiedCount: 1 }
        }
        if (filter.consumed === false && challenge.consumed) return { modifiedCount: 0 }
        Object.assign(challenge, update.$set)
        return { modifiedCount: 1 }
    })
    t.mock.method(Challenge, 'findOneAndUpdate', (filter) => ({
        lean: async () => {
            const challenge = challenges.get(filter._id)
            if (!challenge || challenge.consumed) return null
            challenge.attempts += 1
            return { ...challenge }
        }
    }))
    const deliver = t.mock.method(axios, 'post', async (_url, payload) => {
        assert.equal(payload.to.phone_number, '919876500002')
        whatsappCode = payload.content.template.components[0].parameters[0].text
        return { status: 200 }
    })
    t.mock.method(axios, 'get', async (_url, { params }) => {
        assert.equal(params.number, '919876500002')
        smsCode = params.text.match(/\d{6}/)[0]
        return { data: { ErrorCode: '000' } }
    })

    async function call(handler, body) {
        const reply = {
            status(code) { this.statusCode = code; return this },
            json(payload) { this.payload = payload; return this }
        }
        return handler({ user: { acc_id: 'signed-in-worker' }, body }, reply, (error) => { throw error })
    }

    assert.equal((await call(controller.requestOtp, {
        type: 'official_number', expected: { country_code: '91', number: '9876500003' }
    })).statusCode, 409)
    assert.equal(deliver.mock.callCount(), 0)

    const sent = await call(controller.requestOtp, {
        acc_id: 'different-worker', type: 'official_number', channel: 'whatsapp', country_code: '+44', mobile_number: '1234567890'
    })
    assert.equal(sent.statusCode, 201)
    assert.equal((await call(controller.requestOtp, { type: 'official_number', channel: 'sms' })).statusCode, 201)
    assert.equal((await call(controller.requestOtp, { type: 'relative_contact', channel: 'sms' })).statusCode, 400)
    assert.ok(challenges.has('signed-in-worker:official_number:sms'))
    assert.notEqual(challenges.get('signed-in-worker:official_number:whatsapp').code_hash, whatsappCode)
    assert.equal((await call(controller.verifyOtp, { type: 'secondary_number', channel: 'whatsapp', otp: whatsappCode })).statusCode, 400)
    assert.equal((await call(controller.verifyOtp, {
        type: 'official_number', channel: 'sms', otp: smsCode === '000000' ? '000001' : '000000'
    })).statusCode, 400)
    assert.equal(saveContact.mock.callCount(), 0)

    for (const [channel, otp, field] of [['whatsapp', whatsappCode, 'wa_verified'], ['sms', smsCode, 'verified']]) {
        const verified = await call(controller.verifyOtp, { type: 'official_number', channel, otp })
        assert.equal(verified.statusCode, 201)
        assert.ok(verified.payload.data.contact[field] instanceof Date)
        const [filter, update] = saveContact.mock.calls.at(-1).arguments
        assert.equal(filter._id, 'signed-in-worker')
        assert.equal(filter['official_number.number'], '9876500002')
        assert.equal(filter['official_number.' + field], null)
        assert.deepEqual(Object.keys(update.$set), ['official_number.' + field])
        assert.equal((await call(controller.verifyOtp, { type: 'official_number', channel, otp })).statusCode, 400)
    }
    assert.equal(saveContact.mock.callCount(), 2)
})

test('WhatsApp delivery requires wa_verified and never treats an existing SMS date as WhatsApp proof', () => {
    const date = new Date()
    const staff = Staff.hydrate({
        primary_number: { country_code: '91', number: '9876500001' },
        official_number: { country_code: '91', number: '9876500002', verified: date },
        whatsapp_number: { country_code: '+91', number: '9876500002', verified: date }
    })
    assert.equal(whatsappVerification(staff, 'primary_number'), null)
    assert.equal(whatsappVerification(staff, 'official_number'), null)
    assert.equal(whatsappRecipient(staff), null)
    staff.primary_number.wa_verified = date
    assert.equal(whatsappRecipient(staff), '919876500001')
})

test('primary SMS status preserves the staff date and never substitutes Central Auth login verification', () => {
    const staffDate = new Date('2024-01-02')
    const central = { country_code: '91', mobile_number: '9876500001', mobile_verified_at: new Date('2025-01-02') }
    assert.equal(resolvePrimaryNumber(null, central).verified, null)
    assert.deepEqual(resolvePrimaryNumber({ country_code: '+91', number: central.mobile_number, verified: staffDate }, central).verified, staffDate)
})

test('staff phone rules allow primary and official to match but reject a matching secondary', async (t) => {
    const primary = { country_code: '91', number: '9876500001' }
    const worker = { primary_number: primary, updatedAt: new Date() }
    t.mock.method(Staff, 'findOne', () => ({ lean: async () => worker }))
    const save = t.mock.method(Staff, 'updateOne', async () => ({ matchedCount: 1 }))
    const call = (handler, body) => {
        const res = { status(code) { this.code = code; return this }, json(payload) { return { code: this.code, payload } } }
        return handler({ params: { accId: 'worker-id' }, body }, res, (error) => { throw error })
    }

    const create = await call(createAccount, {
        first_name: 'Test', last_name: 'Worker', dob: '1990-01-01', designation: 'test',
        primary_number: primary, secondary_number: { ...primary, country_code: '+91' }
    })
    assert.equal(create.code, 400)
    assert.equal((await call(adminUpdateWorkerMobileNumbers, { secondary_number: primary })).code, 400)
    assert.equal(save.mock.callCount(), 0)
    assert.equal((await call(adminUpdateWorkerMobileNumbers, { official_number: primary })).code, 200)
    assert.deepEqual(save.mock.calls[0].arguments[1].$set.official_number, {
        ...primary, verified: null, wa_verified: null
    })
})

test('reloading a staff profile returns each saved mobile number and its verification dates', async (t) => {
    const accId = new Staff.base.Types.ObjectId()
    const sms = new Date('2025-03-04')
    const whatsapp = new Date('2025-04-05')
    const worker = Staff.hydrate({
        _id: accId,
        secondary_number: { country_code: '+91', number: '9876500002', verified: sms },
        official_number: { country_code: '91', number: '9876500003', wa_verified: whatsapp }
    })
    worker._doc.designation = { designation: 'Test designation' }
    t.mock.method(Staff, 'findOne', () => ({ populate: async () => worker }))
    t.mock.method(staffServices, 'staffDataVerificationStatus', async () => ({ percentage: 0 }))
    const centralAuth = require('../services/central_auth_services')
    t.mock.method(centralAuth, 'isCentralAuthEnabled', () => false)

    const res = { status(code) { this.code = code; return this }, json(body) { return body.data } }
    const profile = await getSingeStaffInfo(
        { params: { accId: String(accId) }, query: { profession: 'yes' } }, res, (error) => { throw error }
    )

    assert.equal(res.code, 201)
    assert.deepEqual(profile.secondary_number, {
        country_code: '91', number: '9876500002', verified: sms, wa_verified: null
    })
    assert.deepEqual(profile.official_number, {
        country_code: '91', number: '9876500003', wa_verified: whatsapp
    })
})
