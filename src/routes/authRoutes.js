const express = require('express');
const bcrypt = require('bcryptjs');
const { getCollection } = require('../config/db');
const { signUserToken, verifyToken } = require('../middleware/auth');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const BCRYPT_SALT_ROUNDS = 10;

function sanitizeUser(user) {
  if (!user) return null;
  return {
    _id: String(user._id),
    name: user.name,
    email: user.email,
    avatar: user.avatar || '',
    bloodGroup: user.bloodGroup,
    district: user.district,
    upazila: user.upazila,
    role: user.role || 'donor',
    status: user.status || 'active',
    createdAt: user.createdAt,
  };
}

/**
 * POST /auth/register
 * Registers a new user with default `donor` role and `active` status.
 */
router.post('/auth/register', async (req, res, next) => {
  try {
    const {
      name,
      email,
      avatar,
      bloodGroup,
      district,
      upazila,
      password,
      confirm_password: confirmPassword,
    } = req.body || {};

    if (typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ message: 'Name must be at least 2 characters.' });
    }
    if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }
    if (!VALID_BLOOD_GROUPS.includes(bloodGroup)) {
      return res.status(400).json({ message: 'Please select a valid blood group.' });
    }
    if (typeof district !== 'string' || !district.trim()) {
      return res.status(400).json({ message: 'District is required.' });
    }
    if (typeof upazila !== 'string' || !upazila.trim()) {
      return res.status(400).json({ message: 'Upazila is required.' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters long.' });
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ message: 'Passwords do not match.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const users = getCollection('users');
    const existing = await users.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
    const newUser = {
      name: name.trim(),
      email: normalizedEmail,
      avatar: typeof avatar === 'string' ? avatar.trim() : '',
      bloodGroup,
      district: district.trim(),
      upazila: upazila.trim(),
      role: 'donor',
      status: 'active',
      passwordHash,
      createdAt: new Date(),
    };

    const result = await users.insertOne(newUser);
    res.status(201).json({
      message: 'Registration successful! Please log in to continue.',
      user: sanitizeUser({ ...newUser, _id: result.insertedId }),
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ message: 'An account with this email already exists.' });
    }
    next(err);
  }
});

/**
 * POST /auth/login
 * Authenticates a registered user by email and password and returns a signed JWT.
 */
router.post('/auth/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'Email and password are required.' });
    }

    const users = getCollection('users');
    const user = await users.findOne({ email: email.trim().toLowerCase() });
    if (!user || !user.passwordHash) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const safeUser = sanitizeUser(user);
    const token = signUserToken(safeUser);

    res.json({
      message: 'Login successful!',
      token,
      user: safeUser,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /auth/me
 * Returns the authenticated user's profile.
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
