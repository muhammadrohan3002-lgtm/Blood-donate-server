const express = require('express');
const { getCollection } = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function buildRequestTimeSeries(docs) {
  const dailyMap = new Map();
  const weeklyMap = new Map();
  const monthlyMap = new Map();

  for (const doc of docs) {
    const dt = doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt);
    if (Number.isNaN(dt.getTime())) continue;

    const dayKey = dt.toISOString().slice(0, 10);
    dailyMap.set(dayKey, (dailyMap.get(dayKey) || 0) + 1);

    const monthKey = dt.toISOString().slice(0, 7);
    monthlyMap.set(monthKey, (monthlyMap.get(monthKey) || 0) + 1);

    const utcDate = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
    const dayOfWeek = utcDate.getUTCDay() || 7;
    utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayOfWeek);
    const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
    const weekNum = Math.ceil(((utcDate - yearStart) / 86400000 + 1) / 7);
    const weekKey = `${utcDate.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
    weeklyMap.set(weekKey, (weeklyMap.get(weekKey) || 0) + 1);
  }

  const toSortedSeries = (map, limit) =>
    Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-limit)
      .map(([label, requests]) => ({ label, requests }));

  return {
    daily: toSortedSeries(dailyMap, 14),
    weekly: toSortedSeries(weeklyMap, 8),
    monthly: toSortedSeries(monthlyMap, 6),
  };
}

/**
 * GET /stats/public
 * Public aggregate counters for homepage hero metrics (no PII).
 */
router.get('/stats/public', async (req, res, next) => {
  try {
    const usersCol = getCollection('users');
    const requestsCol = getCollection('donationRequests');
    const fundsCol = getCollection('funds');

    const [activeDonors, totalRequests, aggFunds] = await Promise.all([
      usersCol.countDocuments({ role: 'donor', status: 'active' }),
      requestsCol.countDocuments({}),
      fundsCol.aggregate([{ $group: { _id: null, totalAmount: { $sum: '$amount' } } }]).toArray(),
    ]);

    res.json({
      activeDonors,
      totalRequests,
      totalFunding: Number((aggFunds[0]?.totalAmount || 0).toFixed(2)),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /stats/overview
 * Admin & Volunteer dashboard totals and daily/weekly/monthly request charts.
 */
router.get('/stats/overview', verifyToken, requireRole('admin', 'volunteer'), async (req, res, next) => {
  try {
    const usersCol = getCollection('users');
    const requestsCol = getCollection('donationRequests');
    const fundsCol = getCollection('funds');

    const [totalUsers, totalDonors, totalRequests, aggFunds, allRequests] = await Promise.all([
      usersCol.countDocuments({}),
      usersCol.countDocuments({ role: 'donor' }),
      requestsCol.countDocuments({}),
      fundsCol.aggregate([{ $group: { _id: null, totalAmount: { $sum: '$amount' } } }]).toArray(),
      requestsCol.find({}).sort({ createdAt: 1 }).toArray(),
    ]);

    const statusCounts = { pending: 0, inprogress: 0, done: 0, canceled: 0 };
    for (const item of allRequests) {
      if (item.donationStatus in statusCounts) {
        statusCounts[item.donationStatus] += 1;
      }
    }

    res.json({
      totalUsers,
      totalDonors,
      totalRequests,
      totalFunding: Number((aggFunds[0]?.totalAmount || 0).toFixed(2)),
      statusCounts,
      charts: buildRequestTimeSeries(allRequests),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /contacts
 * Public endpoint for the Home page Contact Us form.
 */
router.post('/contacts', async (req, res, next) => {
  try {
    const { name, email, message } = req.body || {};
    if (typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({ message: 'Please enter your name.' });
    }
    if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }
    if (typeof message !== 'string' || message.trim().length < 5) {
      return res.status(400).json({ message: 'Please write a message of at least 5 characters.' });
    }

    const contactsCol = getCollection('contacts');
    await contactsCol.insertOne({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      message: message.trim(),
      createdAt: new Date(),
    });

    res.status(201).json({
      message: 'Message received! Our RedPulse coordinator team will reach out shortly.',
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
