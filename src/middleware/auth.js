const jwt = require('jsonwebtoken');
const { getCollection } = require('../config/db');

function getJwtSecret() {
  const secret = (process.env.JWT_SECRET || process.env.ACCESS_TOKEN_SECRET || '').trim();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured in server environment variables.');
  }
  return secret;
}

/**
 * Signs a 7-day JWT token containing identity and role claims.
 */
function signUserToken(user) {
  return jwt.sign(
    {
      userId: user._id ? String(user._id) : undefined,
      email: user.email,
      name: user.name || '',
      role: user.role || 'donor',
    },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

/**
 * Verifies the Bearer JWT and hydrates fresh role/status from MongoDB.
 */
async function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Unauthorized access: authentication token required.' });
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'Unauthorized access: malformed token.' });
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret());
    const users = getCollection('users');
    const dbUser = await users.findOne({ email: String(decoded.email || '').toLowerCase() });
    if (!dbUser) {
      return res.status(401).json({ message: 'Unauthorized access: account no longer exists.' });
    }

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
    if (err.message && err.message.includes('JWT_SECRET')) {
      return next(err);
    }
    return res.status(401).json({ message: 'Unauthorized access: invalid or expired token.' });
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
  signUserToken,
  verifyToken,
  verifyActiveUser,
  requireRole,
};
