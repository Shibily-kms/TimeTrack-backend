const express = require('express');
const router = express.Router();
const { verifyToken, verifyOrigin } = require('../../../middleware/verify-middleware')
const staffController = require('../../../controllers/staff-controllers')

// Account create
router.post('/new-account', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.createAccount)

// Get all Accounts
router.get('/account/list', verifyToken, verifyOrigin([
    'ttcr_stfAcc_read', 'ttcr_stfAcc_write', 'ttcr_anlz_read', 'ttcr_anlz_write', 'ttcr_rprt_read', 'ttcr_rprt_write'
]), staffController.getAllStaffs)
router.get('/initial-info', verifyToken, verifyOrigin(['ttcr_stfAcc_read', 'ttcr_stfAcc_write']), staffController.getInitialAccountInfo)
router.get('/account/:accId', verifyToken, verifyOrigin(['ttcr_stfAcc_read', 'ttcr_stfAcc_write']), staffController.getSingeStaffInfo)
router.get('/account/:accId/profile-status', verifyToken, staffController.getProfileDataVerification)


// Common Update
router.put('/profile/common-data', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.updateWorkerCommonData)

// Update Profile
router.put('/account/:accId/info', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.adminUpdateWorkerInfo)
router.put('/account/:accId/primary-mobile', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.adminUpdateWorkerPrimaryMobile)
router.put('/account/:accId/mobile-numbers', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.adminUpdateWorkerMobileNumbers)
router.put('/account/:accId/relative-contact', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.adminUpdateWorkerRelative)
router.put('/account/:accId/block', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.adminSetWorkerBlocked)
router.put('/account/:accId/app-access', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.adminUpdateWorkerAppAccess)
router.put('/account/:accId/settings', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.updateSettings)
router.post('/account/:accId/profile-image/upload-url', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.getProfileImageUploadUrls)
router.put('/account/:accId/profile-image', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.saveProfileImage)
router.delete('/account/:accId/profile-image', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.deleteProfileImage)

// Delete Account
router.delete('/account/:accId', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.deleteStaffAccount)

// Pro account
router.post('/pro-account', verifyToken, verifyOrigin(['dvur_backup_read']), staffController.verifyAndAddProAccount)
router.get('/pro-account/list', verifyToken, verifyOrigin(['dvur_backup_read']), staffController.getAllProAccounts)
router.delete('/pro-account/deactivate', verifyToken, verifyOrigin(['dvur_backup_read']), staffController.deactivateProAccount)


// Software origins (App Origin Access)
router.get('/software-origins/all/staff-summary', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.getAllStaffOriginsSummary)
router.get('/software-origins/:origin_id/list', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.getStaffListOriginBase)
router.put('/software-origins/:origin_id/staff/:accId', verifyToken, verifyOrigin(['ttcr_stfAcc_write']), staffController.updateStaffOriginAccess)


// catch 404 and forward to error handler
router.use((req, res, next) => {
    const error = new Error('URL not found');
    error.statusCode = 404;
    next(error);
});

module.exports = router
