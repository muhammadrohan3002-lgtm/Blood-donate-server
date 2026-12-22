const { getCollection } = require('../config/db');
const { getSessionFromNodeHeaders } = require('../config/auth');

/**
 * Verifies the Better Auth session (via cookie or Bearer token)
 * and hydrates fresh role/status/donor metadata from MongoDB `users`.
 */
async function verifyToken(req, res, next) {
  try {
    const sessionData = await getSessionFromNodeHeaders(req.headers);
    if (!sessionData || !sessionData.user?.email) {
      return res.status(401).json({
        message: 'Unauthorized access: authentication session or token required.',
      });
    }

    const users = getCollection('users');
    const dbUser = await users.findOne({
      email: String(sessionData.user.email).toLowerCase(),
    });
    if (!dbUser) {
      return res.status(401).json({
        message: 'Unauthorized access: account no longer exists.',
      });
    }

    req.authSession = sessionData.session;
    req.user = {
      _id: String(dbUser._id),
      email: dbUser.email,
      name: dbUser.name,
      avatar: dbUser.avatar || '',
      bloodGroup: dbUser.bloodGroup || '',
      district: dbUser.district || '',
      upazila: dbUser.upazila || '',
      role: dbUser.role || 'donor',
      status: dbUser.status || 'active',
    };
    next();
  } catch (err) {
    if (err.message && err.message.includes('BETTER_AUTH_SECRET')) {
      return next(err);
    }
    return res.status(401).json({
      message: 'Unauthorized access: invalid or expired session.',
    });
  }
}

/**
 * Ensures the authenticated account is active (not blocked by an admin).
 */
function verifyActiveUser(req, res, next) {
  if (!req.user || req.user.status !== 'active') {
    return res.status(403).json({
      message: 'Forbidden: your account is blocked and cannot perform this action.',
    });
  }
  next();
}

/**
 * Restricts route access to one of the specified roles.
 */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: `Forbidden: requires ${allowedRoles.join(' or ')} role.`,
      });
    }
    next();
  };
}

module.exports = {
  verifyToken,
  verifyActiveUser,
  requireRole,
};
