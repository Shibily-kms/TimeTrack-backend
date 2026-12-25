const router = require('express').Router()
const { errorResponse } = require('../../../helpers/response-helper')

router.post([
    '/account-sign-in',
    '/take-token',
    '/rotate-token',
    '/reset-text-password',
    '/change-text-password',
    '/otp-v/send',
    '/otp-v/verify'
], (_req, res) => {
    res.status(410).json(errorResponse('This TimeTrack authentication endpoint has retired. Use Central Auth.', 410))
})

module.exports = router
