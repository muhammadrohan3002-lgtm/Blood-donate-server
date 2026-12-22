const express = require('express');
const { getCollection } = require('../config/db');
const { VALID_BLOOD_GROUPS } = require('../config/constants');

const router = express.Router();

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toPublicDonor(user) {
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
  };
}

/**
 * GET /donors/search
 * Public donor search filtered by bloodGroup, district, and upazila among active accounts.
 */
router.get('/donors/search', async (req, res, next) => {
  try {
    const { bloodGroup, district, upazila } = req.query;
    const filter = {
      status: 'active',
      bloodGroup: { $in: VALID_BLOOD_GROUPS },
    };

    if (bloodGroup && VALID_BLOOD_GROUPS.includes(bloodGroup)) {
      filter.bloodGroup = bloodGroup;
    }
    if (typeof district === 'string' && district.trim()) {
      filter.district = { $regex: `^${escapeRegex(district.trim())}$`, $options: 'i' };
    }
    if (typeof upazila === 'string' && upazila.trim()) {
      filter.upazila = { $regex: `^${escapeRegex(upazila.trim())}$`, $options: 'i' };
    }

    const users = getCollection('users');
    const results = await users.find(filter).sort({ createdAt: -1 }).toArray();

    res.json({
      donors: results.map(toPublicDonor),
      total: results.length,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
