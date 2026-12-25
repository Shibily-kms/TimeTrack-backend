const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const StaffModel = require('../models/staff-model');
const { errorResponse } = require('../helpers/response-helper');
const { createCentralJwtVerifier } = require('./verify_central_jwt');

const centralAuthApiBase = (
  process.env.CENTRAL_AUTH_BASE_URL ||
  process.env.CENTRAL_AUTH_API_URL ||
  'http://localhost:8080'
).replace(/\/+$/, '');

const verifyToken = createCentralJwtVerifier({
  issuer: process.env.CENTRAL_AUTH_ISSUER || 'https://auth.api.alliancewatersolutions.com',
  audience: ['alliance-apis', 'timetrack'],
  publicKeyPem: process.env.CENTRAL_AUTH_PUBLIC_KEY_PEM || null,
  jwksUri: process.env.CENTRAL_AUTH_JWKS_URI || `${centralAuthApiBase}/.well-known/jwks.json`,
  sessionCheckUrl: `${centralAuthApiBase}/v1/auth/session`,

  resolveWorkerContext: async (baseUser) => {
    const staff = await StaffModel.findOne({
      uuid: baseUser.worker_uuid,
      delete: { $ne: true },
      central_auth_linked_at: { $type: 'date' },
    }).lean();

    if (!staff) {
      return false;
    }

    return {
      acc_id: String(staff._id),
      dvc_id: baseUser.session_id,
      worker_uuid: staff.uuid,
    };
  },
});

const verifyOrigin = (acCodes = []) => {
  return async (req, res, next) => {
    try {
      if (!Array.isArray(acCodes) || acCodes.length === 0) {
        throw Error('Access origin code not provided');
      }

      const worker = await StaffModel.findOne({
        _id: new ObjectId(req.user.acc_id),
        delete: { $ne: true },
        central_auth_linked_at: { $type: 'date' },
      }, 'origins_list').lean();

      if (!worker) {
        return res.status(404).json(errorResponse('Invalid User Id', 404));
      }

      if (acCodes.some((key) => worker.origins_list?.includes(key))) {
        next();
      } else {
        return res.status(404).json(errorResponse('Origin access denied ', 404));
      }
    } catch (error) {
      next(error);
    }
  };
};

module.exports = { verifyToken, verifyOrigin };
