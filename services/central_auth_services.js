const { default: axios } = require('axios');

const getCentralAuthBaseUrl = () => {
    const raw =
        process.env.CENTRAL_AUTH_BASE_URL ||
        process.env.CENTRAL_AUTH_API_URL ||
        'http://localhost:8080';
    return raw.replace(/\/$/, '');
};

const getProvisioningKey = () =>
    process.env.CENTRAL_AUTH_PROVISIONING_KEY ||
    process.env.CENTRAL_AUTH_S2S_PROVISIONING_KEY ||
    process.env.S2S_PROVISIONING_API_KEY ||
    '';

const getAdminKey = () =>
    process.env.CENTRAL_AUTH_ADMIN_KEY ||
    process.env.CENTRAL_AUTH_S2S_ADMIN_KEY ||
    process.env.S2S_ADMIN_API_KEY ||
    '';

const isCentralAuthEnabled = () => {
    if (process.env.CENTRAL_AUTH_ENABLED === 'false') {
        return false;
    }
    return Boolean(
        process.env.CENTRAL_AUTH_ENABLED === 'true' ||
        process.env.CENTRAL_AUTH_BASE_URL ||
        process.env.CENTRAL_AUTH_API_URL ||
        getProvisioningKey()
    );
};

const extractCentralAuthError = (error, fallbackMessage) => {
    const apiMsg =
        error?.response?.data?.error?.message ||
        error?.response?.data?.message ||
        error?.message ||
        fallbackMessage;
    const statusCode = error?.response?.status || 502;
    const wrapped = new Error(apiMsg);
    wrapped.statusCode = statusCode;
    return wrapped;
};

const normalizeCountryCode = (countryCode, fallback = '91') => {
    const clean = String(countryCode || fallback)
        .trim()
        .replace(/^\++/, '')
        .replace(/\D/g, '');
    return clean || fallback;
};

/**
 * Provisions a new PENDING worker identity in Central Auth (`POST /v1/accounts`).
 * Uses `worker_uuid` (`staff_datas.uuid`) as the canonical v2 worker identifier,
 * `sid` (`AWS2026...`) as the human-readable Staff ID, and `external_refs.acc_id` for v1 compatibility.
 */
const provisionWorkerAccount = async ({
    workerUuid,
    countryCode = '91',
    mobileNumber,
    channel = 'SMS',
    appAccessEnabled = true,
    timetrackAccId,
    staffSid,
    actorId = 'timetrack-hr',
    idempotencyKey = null
}) => {
    try {
        const baseUrl = getCentralAuthBaseUrl();
        const provisioningKey = getProvisioningKey();

        if (!provisioningKey) {
            const cfgErr = new Error('CENTRAL_AUTH_PROVISIONING_KEY is not configured');
            cfgErr.statusCode = 500;
            throw cfgErr;
        }

        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-Service-Api-Key': provisioningKey,
            'X-Actor-Id': String(actorId)
        };

        if (idempotencyKey) {
            headers['Idempotency-Key'] = String(idempotencyKey);
        }

        const cleanCc = normalizeCountryCode(countryCode, '91');
        const cleanMobile = String(mobileNumber || '').trim().replace(/\D/g, '');

        const payload = {
            worker_uuid: String(workerUuid),
            ...(staffSid ? { sid: String(staffSid) } : {}),
            country_code: cleanCc,
            mobile_number: cleanMobile,
            channel,
            app_access_enabled: appAccessEnabled !== false,
            external_refs: {
                acc_id: String(timetrackAccId)
            }
        };

        const response = await axios.post(`${baseUrl}/v1/accounts`, payload, {
            headers,
            timeout: 10000
        });

        return response?.data?.data || null;
    } catch (error) {
        if (error.statusCode) throw error;
        throw extractCentralAuthError(error, 'Failed to provision worker in Central Auth');
    }
};

/**
 * Fetches worker authentication status, mobile verification, and active session count
 * from Central Auth (`GET /v1/admin/workers/:workerUuid`).
 */
const getWorkerAuthDetails = async (workerUuid) => {
    const adminKey = getAdminKey();
    if (!workerUuid || !adminKey) {
        return null;
    }

    try {
        const baseUrl = getCentralAuthBaseUrl();
        const response = await axios.get(
            `${baseUrl}/v1/admin/workers/${encodeURIComponent(String(workerUuid))}`,
            {
                headers: {
                    'Accept': 'application/json',
                    'X-Service-Api-Key': adminKey
                },
                timeout: 5000
            }
        );

        return response?.data?.data || null;
    } catch (error) {
        return null;
    }
};

/**
 * Updates worker status (`ACTIVE`, `SUSPENDED`, `DISABLED`) in Central Auth
 * (`PATCH /v1/admin/workers/:workerUuid/status`), immediately revoking active sessions when disabled.
 */
const updateWorkerAuthStatus = async ({
    workerUuid,
    status,
    reason = null,
    actorId = 'timetrack-admin'
}) => {
    try {
        const baseUrl = getCentralAuthBaseUrl();
        const adminKey = getAdminKey();

        if (!adminKey) {
            const cfgErr = new Error('CENTRAL_AUTH_ADMIN_KEY is not configured');
            cfgErr.statusCode = 500;
            throw cfgErr;
        }

        const response = await axios.patch(
            `${baseUrl}/v1/admin/workers/${encodeURIComponent(String(workerUuid))}/status`,
            {
                status,
                ...(reason ? { reason: String(reason).slice(0, 256) } : {})
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                    'X-Service-Api-Key': adminKey,
                    'X-Actor-Id': String(actorId)
                },
                timeout: 10000
            }
        );

        return response?.data?.data || null;
    } catch (error) {
        if (error.statusCode) throw error;
        throw extractCentralAuthError(error, 'Failed to update worker status in Central Auth');
    }
};

/**
 * Updates a worker's registered primary mobile number in Central Auth
 * (`PATCH /v1/admin/workers/:workerUuid/mobile`).
 */
const updateWorkerPrimaryMobile = async ({
    workerUuid,
    countryCode = '91',
    mobileNumber,
    revokeSessions = true,
    reason = 'Updated via TimeTrack',
    actorId = 'timetrack'
}) => {
    try {
        const baseUrl = getCentralAuthBaseUrl();
        const adminKey = getAdminKey();

        if (!adminKey) {
            const cfgErr = new Error('CENTRAL_AUTH_ADMIN_KEY is not configured');
            cfgErr.statusCode = 500;
            throw cfgErr;
        }

        const cleanCc = normalizeCountryCode(countryCode, '91');
        const cleanMobile = String(mobileNumber || '').trim().replace(/\D/g, '');

        const response = await axios.patch(
            `${baseUrl}/v1/admin/workers/${encodeURIComponent(String(workerUuid))}/mobile`,
            {
                country_code: cleanCc,
                mobile_number: cleanMobile,
                revoke_sessions: revokeSessions,
                reason
            },
            {
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                    'X-Service-Api-Key': adminKey,
                    'X-Actor-Id': String(actorId)
                },
                timeout: 10000
            }
        );

        return response?.data?.data || null;
    } catch (error) {
        if (error.statusCode) throw error;
        throw extractCentralAuthError(error, 'Failed to update primary mobile in Central Auth');
    }
};

const setWorkerBlocked = async ({ workerUuid, blocked, actorId }) => {
    const adminKey = getAdminKey()
    if (!adminKey) {
        const error = new Error('Central Auth admin access is not configured')
        error.statusCode = 503
        throw error
    }
    try {
        const response = await axios.patch(
            `${getCentralAuthBaseUrl()}/v1/admin/workers/${encodeURIComponent(workerUuid)}/block`,
            { blocked },
            { headers: { 'X-Service-Api-Key': adminKey, 'X-Actor-Id': String(actorId) }, timeout: 10000 }
        )
        return response.data.data
    } catch (error) {
        throw extractCentralAuthError(error, 'Failed to update worker access in Central Auth')
    }
}

const updateWorkerAppAccess = async ({ workerUuid, appAccessEnabled, reason = null, actorId }) => {
    const adminKey = getAdminKey()
    if (!adminKey) {
        const error = new Error('Central Auth admin access is not configured')
        error.statusCode = 503
        throw error
    }
    try {
        const response = await axios.patch(
            `${getCentralAuthBaseUrl()}/v1/admin/workers/${encodeURIComponent(workerUuid)}/app-access`,
            {
                app_access_enabled: Boolean(appAccessEnabled),
                ...(reason ? { reason: String(reason).slice(0, 256) } : {})
            },
            { headers: { 'X-Service-Api-Key': adminKey, 'X-Actor-Id': String(actorId) }, timeout: 10000 }
        )
        return response.data.data
    } catch (error) {
        throw extractCentralAuthError(error, 'Failed to update worker app access in Central Auth')
    }
}

module.exports = {
    getCentralAuthBaseUrl,
    isCentralAuthEnabled,
    normalizeCountryCode,
    provisionWorkerAccount,
    getWorkerAuthDetails,
    updateWorkerAuthStatus,
    updateWorkerPrimaryMobile,
    setWorkerBlocked,
    updateWorkerAppAccess
};
