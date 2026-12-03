const { default: axios } = require('axios');

const getCentralAuthBaseUrl = () => {
    const raw = process.env.CENTRAL_AUTH_BASE_URL || 'http://localhost:8010';
    return raw.replace(/\/$/, '');
};

const isCentralAuthEnabled = () => {
    if (process.env.CENTRAL_AUTH_ENABLED === 'false') {
        return false;
    }
    return Boolean(
        process.env.CENTRAL_AUTH_ENABLED === 'true' ||
        process.env.CENTRAL_AUTH_BASE_URL ||
        process.env.CENTRAL_AUTH_PROVISIONING_KEY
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

/**
 * Provisions a new PENDING worker identity in Central Auth (`POST /v1/accounts`).
 * Uses `worker_uuid` (`staff_datas.uuid`) as the canonical v2 worker identifier,
 * `sid` (`AWS2026...`) as the human-readable Staff ID, and `external_refs.acc_id` for v1 compatibility.
 */
const provisionWorkerAccount = async ({
    workerUuid,
    countryCode = '+91',
    mobileNumber,
    channel = 'SMS',
    timetrackAccId,
    staffSid,
    actorId = 'timetrack-hr',
    idempotencyKey = null
}) => {
    try {
        const baseUrl = getCentralAuthBaseUrl();
        const provisioningKey = process.env.CENTRAL_AUTH_PROVISIONING_KEY;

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

        const formattedCc = String(countryCode || '+91').startsWith('+')
            ? String(countryCode || '+91')
            : `+${String(countryCode)}`;

        const payload = {
            worker_uuid: String(workerUuid),
            ...(staffSid ? { sid: String(staffSid) } : {}),
            country_code: formattedCc,
            mobile_number: String(mobileNumber),
            channel,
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
    if (!workerUuid || !process.env.CENTRAL_AUTH_ADMIN_KEY) {
        return null;
    }

    try {
        const baseUrl = getCentralAuthBaseUrl();
        const response = await axios.get(
            `${baseUrl}/v1/admin/workers/${encodeURIComponent(String(workerUuid))}`,
            {
                headers: {
                    'Accept': 'application/json',
                    'X-Service-Api-Key': process.env.CENTRAL_AUTH_ADMIN_KEY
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
        const adminKey = process.env.CENTRAL_AUTH_ADMIN_KEY;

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
    countryCode = '+91',
    mobileNumber,
    revokeSessions = true,
    reason = 'Updated via TimeTrack',
    actorId = 'timetrack'
}) => {
    try {
        const baseUrl = getCentralAuthBaseUrl();
        const adminKey = process.env.CENTRAL_AUTH_ADMIN_KEY;

        if (!adminKey) {
            const cfgErr = new Error('CENTRAL_AUTH_ADMIN_KEY is not configured');
            cfgErr.statusCode = 500;
            throw cfgErr;
        }

        const formattedCc = String(countryCode || '+91').startsWith('+')
            ? String(countryCode || '+91')
            : `+${String(countryCode)}`;

        const response = await axios.patch(
            `${baseUrl}/v1/admin/workers/${encodeURIComponent(String(workerUuid))}/mobile`,
            {
                country_code: formattedCc,
                mobile_number: String(mobileNumber),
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

module.exports = {
    getCentralAuthBaseUrl,
    isCentralAuthEnabled,
    provisionWorkerAccount,
    getWorkerAuthDetails,
    updateWorkerAuthStatus,
    updateWorkerPrimaryMobile
};
