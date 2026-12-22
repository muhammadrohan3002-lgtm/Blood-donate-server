const express = require('express');
const { getCollection } = require('../config/db');
const { VALID_BLOOD_GROUPS } = require('../config/constants');
const {
  generateOneTimeTokenFromNodeHeaders,
  getGoogleAuthInfo,
  getSessionFromNodeHeaders,
} = require('../config/auth');
const { verifyToken } = require('../middleware/auth');

const router = express.Router();

function sanitizeUser(user) {
  if (!user) return null;
  return {
    _id: String(user._id),
    name: user.name,
    email: user.email,
    avatar: user.avatar || '',
    bloodGroup: user.bloodGroup || '',
    district: user.district || '',
    upazila: user.upazila || '',
    role: user.role || 'donor',
    status: user.status || 'active',
    createdAt: user.createdAt,
  };
}

function resolveSafeClientOrigin(candidateOrigin) {
  const fallback = (process.env.CLIENT_URL || 'http://localhost:5174').trim().replace(/\/+$/, '');
  if (!candidateOrigin || typeof candidateOrigin !== 'string') return fallback;
  const cleaned = candidateOrigin.trim().replace(/\/+$/, '');

  const configured = [process.env.CLIENT_URL, process.env.ALLOWED_ORIGINS]
    .filter(Boolean)
    .flatMap((entry) => entry.split(','))
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configured.includes(cleaned)) return cleaned;
  if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(cleaned)) return cleaned;
  if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(cleaned)) return cleaned;
  return fallback;
}

function resolveSafeNextPath(nextPath) {
  if (typeof nextPath !== 'string' || !nextPath.startsWith('/') || nextPath.startsWith('//')) {
    return '/dashboard';
  }
  return nextPath;
}

/**
 * GET /auth/providers
 * Tells the client which Better Auth login providers are enabled.
 */
router.get('/auth/providers', (req, res) => {
  const google = getGoogleAuthInfo();
  res.json({
    authProvider: 'better-auth',
    emailPasswordEnabled: true,
    googleEnabled: google.enabled,
    googleMode: google.mode,
    googleClientId: google.clientId,
  });
});

/**
 * GET /auth/oauth-success
 * Same-origin OAuth bridge: exchanges Better Auth session cookie for a short-lived OTT
 * and redirects cleanly to the frontend /oauth-callback route.
 */
router.get('/auth/oauth-success', async (req, res) => {
  const targetOrigin = resolveSafeClientOrigin(req.query.clientOrigin);
  const nextPath = resolveSafeNextPath(req.query.next);

  try {
    const sessionData = await getSessionFromNodeHeaders(req.headers);
    if (!sessionData || !sessionData.user?.email) {
      return res.redirect(
        `${targetOrigin}/login?error=${encodeURIComponent('Google sign-in could not establish a session.')}`
      );
    }

    const ottResult = await generateOneTimeTokenFromNodeHeaders(req.headers);
    const ott = ottResult?.token;
    if (!ott) {
      return res.redirect(
        `${targetOrigin}/login?error=${encodeURIComponent('Unable to issue Better Auth one-time token.')}`
      );
    }

    const redirectUrl = new URL(`${targetOrigin}/oauth-callback`);
    redirectUrl.searchParams.set('ott', ott);
    redirectUrl.searchParams.set('next', nextPath);
    return res.redirect(redirectUrl.toString());
  } catch (err) {
    return res.redirect(
      `${targetOrigin}/login?error=${encodeURIComponent(err.message || 'Google sign-in failed.')}`
    );
  }
});

/**
 * GET /auth/me
 * Returns the authenticated user's profile hydrated from MongoDB.
 */
router.get('/auth/me', verifyToken, (req, res) => {
  res.json(req.user);
});

/**
 * PATCH /auth/profile
 * Updates editable profile details without modifying email, role, or status.
 */
router.patch('/auth/profile', verifyToken, async (req, res, next) => {
  try {
    const { name, avatar, bloodGroup, district, upazila } = req.body || {};
    const updates = { updatedAt: new Date() };

    if (typeof name === 'string') {
      if (name.trim().length < 2) {
        return res.status(400).json({ message: 'Name must be at least 2 characters.' });
      }
      updates.name = name.trim();
    }
    if (typeof avatar === 'string') updates.avatar = avatar.trim();
    if (bloodGroup !== undefined) {
      if (!VALID_BLOOD_GROUPS.includes(bloodGroup)) {
        return res.status(400).json({ message: 'Please select a valid blood group.' });
      }
      updates.bloodGroup = bloodGroup;
    }
    if (typeof district === 'string' && district.trim()) updates.district = district.trim();
    if (typeof upazila === 'string' && upazila.trim()) updates.upazila = upazila.trim();

    const users = getCollection('users');
    await users.updateOne({ email: req.user.email }, { $set: updates });
    const updatedUser = await users.findOne({ email: req.user.email });

    res.json({
      message: 'Profile updated successfully!',
      user: sanitizeUser(updatedUser),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = {
  router,
  sanitizeUser,
  VALID_BLOOD_GROUPS,
};
