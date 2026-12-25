'use strict';

const { createPublicKey } = require('crypto');
const jwt = require('jsonwebtoken');

/**
 * TimeTrack Central Auth RS256 JWT verification.
 */
function createCentralJwtVerifier({
  issuer = 'https://auth.api.alliancewatersolutions.com',
  audience = ['alliance-apis', 'timetrack', 'sales'],
  publicKeyPem = process.env.CENTRAL_AUTH_PUBLIC_KEY_PEM || null,
  jwksUri = process.env.CENTRAL_AUTH_JWKS_URI || null,
  jwksCacheTtlMs = 5 * 60 * 1000,
  sessionCheckUrl = null,
  resolveWorkerContext = null,
} = {}) {
  let jwksCache = { keysByKid: new Map(), defaultPem: null, expiresAt: 0 };

  async function resolveRs256Key(kid) {
    if (publicKeyPem) {
      return publicKeyPem;
    }
    if (!jwksUri) {
      throw new Error('Configure either publicKeyPem or jwksUri for RS256 verification');
    }

    const now = Date.now();
    if (jwksCache.expiresAt <= now || (kid && !jwksCache.keysByKid.has(kid))) {
      const res = await fetch(jwksUri, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        throw new Error(`Failed to fetch JWKS (${res.status})`);
      }
      const body = await res.json();
      const nextMap = new Map();
      let firstPem = null;

      for (const jwk of (body && body.keys) || []) {
        if (jwk.kty === 'RSA') {
          const pem = createPublicKey({ key: jwk, format: 'jwk' })
            .export({ type: 'spki', format: 'pem' })
            .toString();
          if (jwk.kid) nextMap.set(jwk.kid, pem);
          if (!firstPem) firstPem = pem;
        }
      }

      jwksCache = {
        keysByKid: nextMap,
        defaultPem: firstPem,
        expiresAt: now + jwksCacheTtlMs,
      };
    }

    return (kid && jwksCache.keysByKid.get(kid)) || jwksCache.defaultPem;
  }

  function sendUnauthorized(res, message) {
    return res.status(401).json({
      status: 'error',
      statusCode: 401,
      message,
    });
  }

  async function checkCentralSession(authHeader, claims) {
    const options = {
      headers: { Authorization: authHeader, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    };
    const response = await fetch(sessionCheckUrl, options);
    if (response.status !== 404) return response.status;

    // Older Central Auth builds validate the same worker and session on /me.
    const identity = await fetch(new URL('me', sessionCheckUrl), options);
    if (identity.status === 401 || identity.status === 403) return identity.status;
    if (identity.status !== 200) return 503;
    const { data } = await identity.json();
    return data?.worker_uuid === claims.sub && data?.current_session_id === claims.sid ? 204 : 503;
  }

  return async function verifyToken(req, res, next) {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return sendUnauthorized(res, 'Authorization token not provided');
      }

      const token = authHeader.slice(7).trim();
      const decodedComplete = jwt.decode(token, { complete: true });
      const alg = decodedComplete && decodedComplete.header && decodedComplete.header.alg;

      if (alg === 'RS256') {
        const keyPem = await resolveRs256Key(decodedComplete.header.kid);
        if (!keyPem) {
          return sendUnauthorized(res, 'Unable to resolve signing key');
        }

        let claims;
        try {
          claims = jwt.verify(token, keyPem, {
            algorithms: ['RS256'],
            issuer,
            audience,
            clockTolerance: 5,
          });
        } catch (err) {
          const msg =
            err.name === 'TokenExpiredError'
              ? 'Authorization token is expired'
              : 'Invalid Authorization token';
          return sendUnauthorized(res, msg);
        }

        if (sessionCheckUrl) {
          let status;
          try {
            status = await checkCentralSession(authHeader, claims);
          } catch {
            return res.status(503).json({ message: 'Central Auth session check unavailable' });
          }
          if (status === 401 || status === 403) {
            return sendUnauthorized(res, 'Authentication session is invalid or revoked');
          }
          if (status !== 204) {
            return res.status(503).json({ message: 'Central Auth session check unavailable' });
          }
        }

        const baseUser = {
          worker_uuid: String(claims.sub),
          session_id: String(claims.sid),
          sid: claims.staff_sid || null,
          auth_source: 'central_auth_rs256',
        };

        if (typeof resolveWorkerContext === 'function') {
          const extra = await resolveWorkerContext(baseUser, claims);
          if (extra === false) {
            return sendUnauthorized(res, 'Worker is inactive in local application');
          }
          Object.assign(baseUser, extra || {});
        }

        req.user = baseUser;
        return next();
      }

      return sendUnauthorized(res, 'Unsupported or disallowed token algorithm');
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { createCentralJwtVerifier };
