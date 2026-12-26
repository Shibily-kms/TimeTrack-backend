const DEFAULT_STORE_URL = 'https://play.google.com/store/apps/details?id=com.alliance.worker'
const DEFAULT_UPDATE_MESSAGE = 'A new version of Alliance Worker is available. Update to get the latest features and fixes.'
const DEFAULT_FORCE_MESSAGE = 'This version of Alliance Worker is no longer supported. Please update to continue.'

const parsePositiveInt = (value, fallback) => {
    const parsed = Number.parseInt(String(value ?? '').trim(), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

const cleanText = (value, fallback, maxLength = 240) => {
    const text = String(value ?? '').trim()
    return text ? text.slice(0, maxLength) : fallback
}

const parseHttpsUrl = (value, fallback) => {
    const candidate = String(value ?? '').trim()
    if (!candidate) return fallback
    try {
        const parsed = new URL(candidate)
        return parsed.protocol === 'https:' ? parsed.toString() : fallback
    } catch {
        return fallback
    }
}

const getWorkerAppUpdatePolicy = (env = process.env) => {
    const minVersionCode = parsePositiveInt(env.WORKER_ANDROID_MIN_VERSION_CODE, 1)
    const configuredLatest = parsePositiveInt(env.WORKER_ANDROID_LATEST_VERSION_CODE, minVersionCode)
    const latestVersionCode = Math.max(minVersionCode, configuredLatest)
    const latestVersionName = cleanText(env.WORKER_ANDROID_LATEST_VERSION_NAME, '1.0.0', 32)
    const updateMessage = cleanText(env.WORKER_ANDROID_UPDATE_MESSAGE, DEFAULT_UPDATE_MESSAGE, 240)
    const forceMessage = cleanText(env.WORKER_ANDROID_FORCE_MESSAGE, DEFAULT_FORCE_MESSAGE, 240)
    const storeUrl = parseHttpsUrl(env.WORKER_ANDROID_STORE_URL, DEFAULT_STORE_URL)

    return {
        platform: 'ANDROID',
        min_version_code: minVersionCode,
        latest_version_code: latestVersionCode,
        latest_version_name: latestVersionName,
        update_message: updateMessage,
        force_message: forceMessage,
        store_url: storeUrl
    }
}

module.exports = {
    DEFAULT_STORE_URL,
    DEFAULT_UPDATE_MESSAGE,
    DEFAULT_FORCE_MESSAGE,
    getWorkerAppUpdatePolicy
}
