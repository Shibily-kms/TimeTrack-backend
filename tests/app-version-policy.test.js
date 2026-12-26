const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
    DEFAULT_STORE_URL,
    getWorkerAppUpdatePolicy
} = require('../helpers/app-version-helper')

test('returns safe defaults when env vars are unset', () => {
    const policy = getWorkerAppUpdatePolicy({})
    assert.equal(policy.platform, 'ANDROID')
    assert.equal(policy.min_version_code, 1)
    assert.equal(policy.latest_version_code, 1)
    assert.equal(policy.latest_version_name, '1.0.0')
    assert.equal(policy.store_url, DEFAULT_STORE_URL)
})

test('ensures latest_version_code is never lower than min_version_code', () => {
    const policy = getWorkerAppUpdatePolicy({
        WORKER_ANDROID_MIN_VERSION_CODE: '5',
        WORKER_ANDROID_LATEST_VERSION_CODE: '3',
        WORKER_ANDROID_LATEST_VERSION_NAME: '2.0.0'
    })
    assert.equal(policy.min_version_code, 5)
    assert.equal(policy.latest_version_code, 5)
    assert.equal(policy.latest_version_name, '2.0.0')
})

test('rejects invalid or non-HTTPS store URLs and falls back safely', () => {
    const httpPolicy = getWorkerAppUpdatePolicy({
        WORKER_ANDROID_STORE_URL: 'http://example.com/app.apk'
    })
    assert.equal(httpPolicy.store_url, DEFAULT_STORE_URL)

    const validPolicy = getWorkerAppUpdatePolicy({
        WORKER_ANDROID_STORE_URL: 'https://play.google.com/store/apps/details?id=com.alliance.worker'
    })
    assert.equal(validPolicy.store_url, 'https://play.google.com/store/apps/details?id=com.alliance.worker')
})

test('ignores zero, negative, or non-numeric version codes', () => {
    const policy = getWorkerAppUpdatePolicy({
        WORKER_ANDROID_MIN_VERSION_CODE: '0',
        WORKER_ANDROID_LATEST_VERSION_CODE: 'abc'
    })
    assert.equal(policy.min_version_code, 1)
    assert.equal(policy.latest_version_code, 1)
})
