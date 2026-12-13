const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const StaffModel = require('../models/staff-model');
const StaffAccountModel = require('../models/staff-account');
const DeviceLogModel = require('../models/device-logs');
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
  mode: process.env.AUTH_MIGRATION_MODE || 'dual',
  legacyHs256Secret: process.env.ACCESS_TOKEN || null,

  resolveWorkerContext: async (baseUser) => {
    let staff = await StaffModel.findOne({
      uuid: baseUser.worker_uuid,
      delete: { $ne: true },
    }).lean();

    // Fallback lookup by Staff ID (sid) if uuid was not backfilled on an individual record yet
    if (!staff && baseUser.sid) {
      staff = await StaffModel.findOne({
        sid: baseUser.sid,
        delete: { $ne: true },
      }).lean();
    }

    if (!staff) {
      return false;
    }

    return {
      acc_id: String(staff._id),
      dvc_id: baseUser.session_id,
      worker_uuid: staff.uuid || baseUser.worker_uuid,
    };
  },

  verifyLegacySession: async (decodedToken) => {
    if (!decodedToken || Date.now() >= decodedToken.exp * 1000) {
      return null;
    }

    const dvc_id = decodedToken.dvcId;
    const acc_id = decodedToken.accId;
    const worker_uuid = decodedToken.workerUuid;

    const [user, device] = await Promise.all([
      StaffModel.findOne({ uuid: worker_uuid, delete: { $ne: true } }).lean(),
      DeviceLogModel.findOne({ dvc_id }).lean(),
    ]);

    if (!user || !device || device.terminated) {
      return null;
    }

    await DeviceLogModel.updateOne({ dvc_id }, { $set: { last_active: new Date() } });

    return {
      acc_id,
      dvc_id,
      worker_uuid,
    };
  },
});

const verifyOrigin = (acCodes = []) => {
  return async (req, res, next) => {
    try {
      if (!acCodes[0] && typeof acCodes !== 'object') {
        throw Error('Access origin code not provided');
      }

      const accountData = await StaffAccountModel.findOne({
        acc_id: new ObjectId(req.user.acc_id),
        dropped_account: { $ne: true },
      });

      if (!accountData) {
        return res.status(404).json(errorResponse('Invalid User Id', 404));
      }

      if (acCodes.some((key) => accountData.allowed_origins.includes(key))) {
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
