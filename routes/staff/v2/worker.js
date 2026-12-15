const express = require('express');
const router = express.Router();
const { verifyToken } = require('../../../middleware/verify-middleware')
const staffController = require('../../../controllers/staff-controllers')
const contactVerification = require('../../../controllers/contact-verification-controller')
const { errorResponse } = require('../../../helpers/response-helper')

//? Base Route : /v2/worker
//? Base In Domain : api.staff.domain.com/v2/worker/


// Get single Details
router.get('/initial-info', verifyToken, staffController.getInitialAccountInfo)
const ownProfile = (req, res, next) => String(req.user.acc_id) === req.params.accId
    ? next()
    : res.status(403).json(errorResponse('Profile access denied', 403))
router.get('/account/:accId', verifyToken, ownProfile, staffController.getSingeStaffInfo)
router.get('/account/:accId/profile-status', verifyToken, ownProfile, staffController.getProfileDataVerification)

// Verify an existing contact.
router.post('/contact/otp/request', verifyToken, contactVerification.requestOtp)
router.post('/contact/otp/verify', verifyToken, contactVerification.verifyOtp)

const legacyDeviceRoute = (_req, res) => {
    res.status(410).json(errorResponse('TimeTrack device sessions are managed by Central Auth.', 410))
}
router.get('/:accId/device', legacyDeviceRoute)
router.delete(['/:accId/device/:dvcId', '/:accId/device/inactive/terminate'], legacyDeviceRoute)



// catch 404 and forward to error handler
router.use((req, res, next) => {
    const error = new Error('URL not found');
    error.statusCode = 404;
    next(error);
});

module.exports = router
