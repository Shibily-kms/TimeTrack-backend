'use strict';

const mongoose = require('mongoose');
const StaffModel = require('../models/staff-model');
const { successResponse, errorResponse } = require('../helpers/response-helper');
const { sendWorkerNotification, getNotificationHistory } = require('../services/notification_service');

const ALLOWED_CATEGORIES = new Set(['attendance', 'todo', 'security', 'other']);
const ALLOWED_ROUTES = new Set(['home', 'leave', 'todo', 'reports', 'profile_contacts', 'profile_email', 'devices', 'settings', 'notifications']);

const getStaffOptions = async (req, res, next) => {
    try {
        const staff = await StaffModel.find(
            { delete: { $ne: true }, uuid: { $ne: null } },
            { _id: 1, uuid: 1, sid: 1, first_name: 1, last_name: 1, designation: 1 }
        )
            .populate('designation', 'designation')
            .sort({ first_name: 1, last_name: 1 })
            .lean();

        const list = staff.map((item) => ({
            _id: String(item._id),
            uuid: item.uuid,
            sid: item.sid || '',
            name: `${item.first_name || ''} ${item.last_name || ''}`.trim() || item.sid || 'Staff',
            designation: item.designation?.designation || '',
        }));

        return res.status(200).json(successResponse('Active staff options', list, 200));
    } catch (error) {
        return next(error);
    }
};

const sendAdminNotification = async (req, res, next) => {
    try {
        const {
            audience = 'selected',
            staff_ids = [],
            category = 'other',
            title,
            body = '',
            route = null,
            target_id = null,
        } = req.body || {};

        const cleanTitle = typeof title === 'string' ? title.trim() : '';
        const cleanBody = typeof body === 'string' ? body.trim() : '';
        const cleanCategory = String(category || 'other').trim().toLowerCase();
        const cleanRoute = route && typeof route === 'string' && route.trim()
            ? route.trim().toLowerCase()
            : null;
        const cleanTargetId = target_id && typeof target_id === 'string' && target_id.trim()
            ? target_id.trim()
            : null;

        if (!cleanTitle) {
            return res.status(400).json(errorResponse('Notification title is required', 400));
        }
        if (cleanTitle.length > 140) {
            return res.status(400).json(errorResponse('Title must be 140 characters or less', 400));
        }
        if (!ALLOWED_CATEGORIES.has(cleanCategory)) {
            return res.status(400).json(errorResponse('Invalid notification category', 400));
        }
        if (cleanRoute && !ALLOWED_ROUTES.has(cleanRoute)) {
            return res.status(400).json(errorResponse('Invalid destination route', 400));
        }

        let targetStaff = [];
        if (audience === 'all') {
            targetStaff = await StaffModel.find(
                { delete: { $ne: true }, uuid: { $ne: null } },
                { uuid: 1 }
            ).lean();
        } else {
            const ids = Array.isArray(staff_ids)
                ? staff_ids.filter((id) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id))
                : [];
            if (!ids.length) {
                return res.status(400).json(errorResponse('Select at least one staff member', 400));
            }
            targetStaff = await StaffModel.find(
                { _id: { $in: ids }, delete: { $ne: true }, uuid: { $ne: null } },
                { uuid: 1 }
            ).lean();
        }

        const workerUuids = Array.from(new Set(targetStaff.map((s) => s.uuid).filter(Boolean)));
        if (!workerUuids.length) {
            return res.status(404).json(errorResponse('No active workers found for the selected audience', 404));
        }

        const result = await sendWorkerNotification({
            workerUuids,
            category: cleanCategory,
            subType: audience === 'all' ? 'admin_broadcast' : 'admin_direct',
            title: cleanTitle,
            body: cleanBody,
            route: cleanRoute,
            targetId: cleanTargetId,
            actorType: 'STAFF',
            actorId: req.user?.worker_uuid || req.user?.acc_id || null,
            data: { audience, recipient_count: workerUuids.length },
        });

        if (!result) {
            return res.status(503).json(
                errorResponse('Notification gateway is not configured or temporarily unavailable', 503)
            );
        }

        return res.status(202).json(successResponse('Notification queued', {
            ...result,
            recipient_count: workerUuids.length,
        }, 202));
    } catch (error) {
        return next(error);
    }
};

const listAdminNotificationHistory = async (req, res, next) => {
    try {
        const { worker_uuid, category, sub_type, status, origin, from, to, page = 1, limit = 25 } = req.query || {};
        const params = { page, limit };
        if (worker_uuid) params.worker_uuid = worker_uuid;
        if (category) params.category = category;
        if (sub_type) params.sub_type = sub_type;
        if (status) params.status = status;
        if (origin) params.origin = origin;
        if (from) params.from = from;
        if (to) params.to = to;

        const data = await getNotificationHistory(params);
        const items = Array.isArray(data?.items) ? data.items : [];

        // Enrich recipient names from TT StaffModel
        const allUuids = Array.from(new Set(items.flatMap((it) => it.worker_uuids || []).filter(Boolean)));
        let staffMap = new Map();
        if (allUuids.length > 0) {
            const staffRows = await StaffModel.find(
                { uuid: { $in: allUuids } },
                { uuid: 1, sid: 1, first_name: 1, last_name: 1 }
            ).lean();
            staffMap = new Map(
                staffRows.map((s) => [
                    s.uuid,
                    {
                        uuid: s.uuid,
                        sid: s.sid || '',
                        name: `${s.first_name || ''} ${s.last_name || ''}`.trim() || s.sid || s.uuid,
                    },
                ])
            );
        }

        const enrichedItems = items.map((item) => ({
            ...item,
            recipients: (item.worker_uuids || []).map((uuid) => staffMap.get(uuid) || { uuid, sid: '', name: uuid }),
        }));

        return res.status(200).json(successResponse('Notification history', {
            items: enrichedItems,
            pagination: data?.pagination || { page: 1, limit: 25, total: 0, total_pages: 0 },
        }, 200));
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json(errorResponse(error.message, error.statusCode));
        }
        return next(error);
    }
};

module.exports = {
    getStaffOptions,
    sendAdminNotification,
    listAdminNotificationHistory,
};
