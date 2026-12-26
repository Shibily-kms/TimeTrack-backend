'use strict';

const axios = require('axios');

function getNotificationConfig() {
    const baseUrl = String(process.env.CN_API_BASE_URL || process.env.CONTROLNEX_API_BASE || '')
        .trim()
        .replace(/\/$/, '');
    const apiKey = String(process.env.CN_NOTIF_KEY_TIMETRACK || '').trim();
    return { baseUrl, apiKey, enabled: Boolean(baseUrl && apiKey) };
}

/**
 * Queues a push notification through ControlNex `/s2s/v2/notifications/push`.
 * Fails open (logs warning & returns null) so core TimeTrack workflows are never blocked.
 */
async function sendWorkerNotification({
    workerUuids,
    title,
    body = '',
    category = 'other',
    subType = null,
    route = null,
    targetId = null,
    notificationId = null,
    data = {},
    actorType = 'SYSTEM',
    actorId = 'timetrack',
}) {
    const { baseUrl, apiKey, enabled } = getNotificationConfig();
    if (!enabled) return null;

    const cleanUuids = Array.from(
        new Set((Array.isArray(workerUuids) ? workerUuids : [workerUuids]).filter(Boolean).map(String))
    );
    if (cleanUuids.length === 0 || !title || !String(title).trim()) return null;

    try {
        const response = await axios.post(
            `${baseUrl}/s2s/v2/notifications/push`,
            {
                notification_id: notificationId || undefined,
                worker_uuids: cleanUuids,
                title: String(title).trim(),
                body: String(body ?? ''),
                category,
                sub_type: subType,
                route,
                target_id: targetId,
                data,
                actor_type: actorType,
                actor_id: actorId,
            },
            {
                timeout: 10000,
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    'X-Service-Api-Key': apiKey,
                },
            }
        );
        return response.data?.data || response.data;
    } catch (err) {
        console.warn('ControlNex notification send failed:', err?.response?.status || err?.message);
        return null;
    }
}

async function getNotificationHistory(params = {}) {
    const { baseUrl, apiKey, enabled } = getNotificationConfig();
    if (!enabled) {
        const err = new Error('ControlNex notification service is not configured (CN_API_BASE_URL / CN_NOTIF_KEY_TIMETRACK)');
        err.statusCode = 503;
        throw err;
    }

    const response = await axios.get(`${baseUrl}/s2s/v2/notifications/history`, {
        params,
        timeout: 15000,
        headers: {
            Accept: 'application/json',
            'X-Service-Api-Key': apiKey,
        },
    });
    return response.data?.data || { items: [], pagination: { page: 1, limit: 25, total: 0, total_pages: 0 } };
}

module.exports = {
    getNotificationConfig,
    sendWorkerNotification,
    getNotificationHistory,
};
