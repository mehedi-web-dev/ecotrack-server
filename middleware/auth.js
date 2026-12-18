const { ObjectId } = require('mongodb');
const { getDB } = require('../config/db');
const { getAuth } = require('../config/auth');

const ROLES = Object.freeze({
  ADMIN: 'admin',
  OPERATOR: 'operator',
  CUSTOMER: 'customer',
});

const VALID_ROLES = new Set(Object.values(ROLES));

let cachedJwkSet;

async function getJwkSet(forceRefresh = false) {
  if (!cachedJwkSet || forceRefresh) {
    const { createLocalJWKSet } = await import('jose');
    const auth = getAuth();
    const jwks = await auth.api.getJwks();
    cachedJwkSet = createLocalJWKSet(jwks);
  }
  return cachedJwkSet;
}

/**
 * Verifies a Better Auth JWT token using Better Auth's JWKS public keys.
 */
async function verifyBearerToken(token) {
  const { jwtVerify } = await import('jose');
  try {
    const jwkSet = await getJwkSet(false);
    return await jwtVerify(token, jwkSet);
  } catch (error) {
    if (error && error.code === 'ERR_JWKS_NO_MATCHING_KEY') {
      const refreshedJwkSet = await getJwkSet(true);
      return await jwtVerify(token, refreshedJwkSet);
    }
    throw error;
  }
}

/**
 * Middleware that requires a valid Better Auth JWT in the Authorization: Bearer <token> header.
 */
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: missing bearer token' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: empty bearer token' });
  }

  try {
    const { payload } = await verifyBearerToken(token);
    const userId = payload.id || payload.sub;
    const role = payload.role;

    if (!userId || typeof role !== 'string' || !VALID_ROLES.has(role)) {
      return res.status(403).json({ error: 'Forbidden: invalid user role' });
    }

    if (role === ROLES.OPERATOR) {
      if (!ObjectId.isValid(String(userId))) {
        return res.status(401).json({ error: 'Unauthorized: invalid user account' });
      }
      const userDoc = await getDB().collection('user').findOne(
        { _id: new ObjectId(String(userId)) },
        { projection: { role: 1, isActive: 1 } }
      );
      if (!userDoc || userDoc.role !== ROLES.OPERATOR || userDoc.isActive === false) {
        return res.status(403).json({ error: 'Forbidden: operator account is deactivated' });
      }
    }

    req.user = {
      id: userId,
      email: payload.email,
      name: payload.name,
      role,
    };

    return next();
  } catch (error) {
    return res.status(401).json({ error: 'Unauthorized: invalid or expired token' });
  }
}

/**
 * Middleware factory that restricts route access to one of the specified roles.
 */
function requireRole(...allowedRoles) {
  const invalidRoles = allowedRoles.filter((role) => !VALID_ROLES.has(role));
  if (invalidRoles.length > 0 || allowedRoles.length === 0) {
    throw new Error(`Invalid role configuration: ${invalidRoles.join(', ')}`);
  }

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized: authentication required' });
    }

    if (!VALID_ROLES.has(req.user.role) || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Forbidden: insufficient permissions' });
    }

    return next();
  };
}

module.exports = {
  ROLES,
  VALID_ROLES,
  requireAuth,
  requireRole,
};
