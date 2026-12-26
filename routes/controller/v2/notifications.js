'use strict';

const express = require('express');
const router = express.Router();
const { verifyToken, verifyOrigin } = require('../../../middleware/verify-middleware');
const notificationController = require('../../../controllers/notification_controller');

// Write-only origin guard: ONLY workers with `ttcr_notif_write` can access
router.get('/staff-options', verifyToken, verifyOrigin(['ttcr_notif_write']), notificationController.getStaffOptions);
router.post('/send', verifyToken, verifyOrigin(['ttcr_notif_write']), notificationController.sendAdminNotification);
router.get('/history', verifyToken, verifyOrigin(['ttcr_notif_write']), notificationController.listAdminNotificationHistory);

router.use((req, res, next) => {
    const error = new Error('URL not found');
    error.statusCode = 404;
    next(error);
});

module.exports = router;
