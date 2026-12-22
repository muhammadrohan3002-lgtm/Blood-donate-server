const express = require('express');
const { getCollection, parseDbId } = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const { sanitizeUser } = require('./authRoutes');

const router = express.Router();

const ALLOWED_STATUSES = ['active', 'blocked'];
const ALLOWED_ROLES = ['donor', 'volunteer', 'admin'];

/**
 * GET /users
 * Admin-only paginated directory with optional active/blocked status filtering.
 */
router.get('/users', verifyToken, requireRole('admin'), async (req, res, next) => {
  try {
    const users = getCollection('users');
    const { status } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

    const filter = {};
    if (status && ALLOWED_STATUSES.includes(status)) {
      filter.status = status;
    }

    const total = await users.countDocuments(filter);
    const list = await users
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    res.json({
      users: list.map(sanitizeUser),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /users/:id/status
 * Allows an admin to block or unblock a user account.
 */
router.patch('/users/:id/status', verifyToken, requireRole('admin'), async (req, res, next) => {
  try {
    const nextStatus = req.body?.status;
    if (!ALLOWED_STATUSES.includes(nextStatus)) {
      return res.status(400).json({ message: 'Status must be "active" or "blocked".' });
    }

    const users = getCollection('users');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await users.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'User not found.' });
    }
    if (String(existing._id) === req.user._id && nextStatus === 'blocked') {
      return res.status(400).json({ message: 'Administrators cannot block their own account.' });
    }

    await users.updateOne(idQuery, { $set: { status: nextStatus, updatedAt: new Date() } });
    const updated = await users.findOne(idQuery);

    res.json({
      message: `User status updated to ${nextStatus}.`,
      user: sanitizeUser(updated),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /users/:id/role
 * Allows an admin to assign donor, volunteer, or admin role to a user.
 */
router.patch('/users/:id/role', verifyToken, requireRole('admin'), async (req, res, next) => {
  try {
    const nextRole = req.body?.role;
    if (!ALLOWED_ROLES.includes(nextRole)) {
      return res.status(400).json({ message: 'Role must be "donor", "volunteer", or "admin".' });
    }

    const users = getCollection('users');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await users.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'User not found.' });
    }
    if (String(existing._id) === req.user._id && nextRole !== 'admin') {
      return res.status(400).json({ message: 'Administrators cannot demote their own account.' });
    }

    await users.updateOne(idQuery, { $set: { role: nextRole, updatedAt: new Date() } });
    const updated = await users.findOne(idQuery);

    res.json({
      message: `User role updated to ${nextRole}.`,
      user: sanitizeUser(updated),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
