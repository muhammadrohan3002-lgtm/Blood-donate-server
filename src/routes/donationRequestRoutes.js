const express = require('express');
const { getCollection, parseDbId, serializeDoc } = require('../config/db');
const { verifyToken, verifyActiveUser, requireRole } = require('../middleware/auth');
const { VALID_BLOOD_GROUPS } = require('./authRoutes');

const router = express.Router();

const ALLOWED_STATUSES = ['pending', 'inprogress', 'done', 'canceled'];

function validateDonationRequestBody(body = {}) {
  const required = [
    ['recipientName', 'Recipient name'],
    ['recipientDistrict', 'Recipient district'],
    ['recipientUpazila', 'Recipient upazila'],
    ['hospitalName', 'Hospital name'],
    ['fullAddress', 'Full address'],
    ['bloodGroup', 'Blood group'],
    ['donationDate', 'Donation date'],
    ['donationTime', 'Donation time'],
    ['requestMessage', 'Request message'],
  ];

  for (const [key, label] of required) {
    if (typeof body[key] !== 'string' || !body[key].trim()) {
      return `${label} is required.`;
    }
  }
  if (!VALID_BLOOD_GROUPS.includes(body.bloodGroup)) {
    return 'Please select a valid blood group.';
  }
  return null;
}

function buildRequestFields(body) {
  return {
    recipientName: body.recipientName.trim(),
    recipientDistrict: body.recipientDistrict.trim(),
    recipientUpazila: body.recipientUpazila.trim(),
    hospitalName: body.hospitalName.trim(),
    fullAddress: body.fullAddress.trim(),
    bloodGroup: body.bloodGroup,
    donationDate: body.donationDate.trim(),
    donationTime: body.donationTime.trim(),
    requestMessage: body.requestMessage.trim(),
  };
}

function canManageFullRequest(existing, user) {
  if (!existing || !user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'volunteer') return false;
  return existing.requesterEmail === user.email;
}

/**
 * GET /donation-requests/pending
 * Public listing of all pending donation requests with optional pagination.
 */
router.get('/donation-requests/pending', async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 9));
    const filter = { donationStatus: 'pending' };

    const total = await requestsCol.countDocuments(filter);
    const list = await requestsCol
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    res.json({
      requests: list.map(serializeDoc),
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
 * GET /donation-requests/my
 * Returns donation requests created by the logged-in user (supports status filter & pagination).
 */
router.get('/donation-requests/my', verifyToken, async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const { status } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

    const filter = { requesterEmail: req.user.email };
    if (status && ALLOWED_STATUSES.includes(status)) {
      filter.donationStatus = status;
    }

    const total = await requestsCol.countDocuments(filter);
    const list = await requestsCol
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    res.json({
      requests: list.map(serializeDoc),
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
 * GET /donation-requests
 * Admin & Volunteer paginated view of all donation requests with status filter.
 */
router.get('/donation-requests', verifyToken, requireRole('admin', 'volunteer'), async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const { status } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

    const filter = {};
    if (status && ALLOWED_STATUSES.includes(status)) {
      filter.donationStatus = status;
    }

    const total = await requestsCol.countDocuments(filter);
    const list = await requestsCol
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    res.json({
      requests: list.map(serializeDoc),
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
 * GET /donation-requests/:id
 * Private details endpoint for a single donation request.
 */
router.get('/donation-requests/:id', verifyToken, async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const doc = await requestsCol.findOne({ _id: parseDbId(req.params.id) });
    if (!doc) {
      return res.status(404).json({ message: 'Donation request not found.' });
    }
    res.json(serializeDoc(doc));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /donation-requests
 * Creates a new donation request with default `pending` status. Blocked users are rejected.
 */
router.post('/donation-requests', verifyToken, verifyActiveUser, async (req, res, next) => {
  try {
    const validationErr = validateDonationRequestBody(req.body);
    if (validationErr) {
      return res.status(400).json({ message: validationErr });
    }

    const requestsCol = getCollection('donationRequests');
    const newRequest = {
      ...buildRequestFields(req.body),
      requesterName: req.user.name,
      requesterEmail: req.user.email,
      donationStatus: 'pending',
      donorName: '',
      donorEmail: '',
      createdAt: new Date(),
    };

    const result = await requestsCol.insertOne(newRequest);
    const created = await requestsCol.findOne({ _id: result.insertedId });

    res.status(201).json({
      message: 'Blood donation request submitted successfully!',
      request: serializeDoc(created || { ...newRequest, _id: result.insertedId }),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /donation-requests/:id
 * Updates request details. Allowed for the requester owner or an Admin (not Volunteers).
 */
router.put('/donation-requests/:id', verifyToken, async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await requestsCol.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'Donation request not found.' });
    }
    if (!canManageFullRequest(existing, req.user)) {
      return res.status(403).json({
        message: 'Forbidden: only the requester or an administrator can edit this donation request.',
      });
    }

    const validationErr = validateDonationRequestBody(req.body);
    if (validationErr) {
      return res.status(400).json({ message: validationErr });
    }

    const updates = { ...buildRequestFields(req.body), updatedAt: new Date() };
    await requestsCol.updateOne(idQuery, { $set: updates });
    const updated = await requestsCol.findOne(idQuery);

    res.json({
      message: 'Donation request updated successfully!',
      request: serializeDoc(updated),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /donation-requests/:id/donate
 * Confirms an active logged-in donor for a pending request, changing status to `inprogress`.
 */
router.patch('/donation-requests/:id/donate', verifyToken, async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const idObj = parseDbId(req.params.id);
    const existing = await requestsCol.findOne({ _id: idObj });
    if (!existing) {
      return res.status(404).json({ message: 'Donation request not found.' });
    }
    if (existing.donationStatus !== 'pending') {
      return res.status(400).json({ message: 'Only pending requests can be claimed for donation.' });
    }

    const result = await requestsCol.updateOne(
      { _id: idObj, donationStatus: 'pending' },
      {
        $set: {
          donationStatus: 'inprogress',
          donorName: req.user.name,
          donorEmail: req.user.email,
          updatedAt: new Date(),
        },
      }
    );
    if (result.matchedCount === 0) {
      return res.status(409).json({ message: 'This request was already claimed by another donor.' });
    }

    const updated = await requestsCol.findOne({ _id: idObj });
    res.json({
      message: 'Thank you! Donation status updated to inprogress.',
      request: serializeDoc(updated),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /donation-requests/:id/status
 * Updates donationStatus.
 * Donors can only transition their own `inprogress` requests to `done` or `canceled`.
 * Admins and Volunteers can update donationStatus on any request.
 */
router.patch('/donation-requests/:id/status', verifyToken, async (req, res, next) => {
  try {
    const nextStatus = req.body?.status;
    if (!ALLOWED_STATUSES.includes(nextStatus)) {
      return res.status(400).json({ message: 'Invalid donation status.' });
    }

    const requestsCol = getCollection('donationRequests');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await requestsCol.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'Donation request not found.' });
    }

    const isPrivileged = req.user.role === 'admin' || req.user.role === 'volunteer';
    if (!isPrivileged) {
      if (existing.requesterEmail !== req.user.email) {
        return res.status(403).json({ message: 'Forbidden: you can only update your own requests.' });
      }
      if (existing.donationStatus !== 'inprogress' || !['done', 'canceled'].includes(nextStatus)) {
        return res.status(400).json({
          message: 'Donors can only mark inprogress requests as done or canceled.',
        });
      }
    }

    await requestsCol.updateOne(idQuery, {
      $set: { donationStatus: nextStatus, updatedAt: new Date() },
    });
    const updated = await requestsCol.findOne(idQuery);

    res.json({
      message: `Donation status updated to ${nextStatus}.`,
      request: serializeDoc(updated),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /donation-requests/:id
 * Deletes a donation request. Allowed for the requester owner or an Admin (not Volunteers).
 */
router.delete('/donation-requests/:id', verifyToken, async (req, res, next) => {
  try {
    const requestsCol = getCollection('donationRequests');
    const idQuery = { _id: parseDbId(req.params.id) };
    const existing = await requestsCol.findOne(idQuery);
    if (!existing) {
      return res.status(404).json({ message: 'Donation request not found.' });
    }
    if (!canManageFullRequest(existing, req.user)) {
      return res.status(403).json({
        message: 'Forbidden: only the requester or an administrator can delete this donation request.',
      });
    }

    const result = await requestsCol.deleteOne(idQuery);
    res.json({
      deletedCount: result.deletedCount,
      message: 'Donation request deleted successfully.',
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
