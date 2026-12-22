const express = require('express');
const Stripe = require('stripe');
const { getCollection, serializeDoc } = require('../config/db');
const { verifyToken } = require('../middleware/auth');

const router = express.Router();

let cachedStripe = null;
let cachedKey = '';

function getStripeClient() {
  const key = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!key) return null;
  if (!cachedStripe || cachedKey !== key) {
    cachedStripe = new Stripe(key);
    cachedKey = key;
  }
  return cachedStripe;
}

/**
 * GET /funds
 * Lists all funding contributions (paginated) and total funding amount.
 */
router.get('/funds', verifyToken, async (req, res, next) => {
  try {
    const fundsCol = getCollection('funds');
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

    const total = await fundsCol.countDocuments({});
    const list = await fundsCol
      .find({})
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    const agg = await fundsCol
      .aggregate([{ $group: { _id: null, totalAmount: { $sum: '$amount' } } }])
      .toArray();
    const totalAmount = agg[0]?.totalAmount || 0;

    res.json({
      funds: list.map(serializeDoc),
      total,
      totalAmount: Number(totalAmount.toFixed(2)),
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /funds/create-payment-intent
 * Creates a Stripe PaymentIntent in USD for the requested contribution amount.
 */
router.post('/funds/create-payment-intent', verifyToken, async (req, res, next) => {
  try {
    const amount = Number(req.body?.amount);
    if (Number.isNaN(amount) || amount < 1) {
      return res.status(400).json({ message: 'Please enter a valid funding amount of at least $1.' });
    }

    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(503).json({
        message: 'Stripe payment gateway is not configured on the server (missing STRIPE_SECRET_KEY).',
      });
    }

    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100),
      currency: 'usd',
      metadata: {
        donorEmail: req.user.email,
        donorName: req.user.name,
      },
      automatic_payment_methods: { enabled: true },
    });

    res.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /funds
 * Records a completed Stripe contribution in the `funds` collection.
 */
router.post('/funds', verifyToken, async (req, res, next) => {
  try {
    const amount = Number(req.body?.amount);
    const paymentIntentId = typeof req.body?.paymentIntentId === 'string' ? req.body.paymentIntentId.trim() : '';

    if (Number.isNaN(amount) || amount < 1) {
      return res.status(400).json({ message: 'Valid contribution amount is required.' });
    }
    if (!paymentIntentId) {
      return res.status(400).json({ message: 'Stripe paymentIntentId is required.' });
    }

    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(503).json({
        message: 'Stripe payment gateway is not configured on the server (missing STRIPE_SECRET_KEY).',
      });
    }

    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (!intent || intent.status !== 'succeeded') {
      return res.status(400).json({ message: 'Stripe payment has not succeeded yet.' });
    }

    const fundsCol = getCollection('funds');
    const existing = await fundsCol.findOne({ transactionId: paymentIntentId });
    if (existing) {
      return res.json({
        message: 'Funding contribution already recorded.',
        fund: serializeDoc(existing),
      });
    }

    const verifiedAmount = Number((intent.amount / 100).toFixed(2));
    const fundDoc = {
      userName: req.user.name,
      userEmail: req.user.email,
      userAvatar: req.user.avatar || '',
      amount: verifiedAmount,
      currency: intent.currency || 'usd',
      transactionId: paymentIntentId,
      createdAt: new Date(),
    };

    const result = await fundsCol.insertOne(fundDoc);
    const created = await fundsCol.findOne({ _id: result.insertedId });

    res.status(201).json({
      message: 'Thank you for supporting RedPulse blood bank operations!',
      fund: serializeDoc(created || { ...fundDoc, _id: result.insertedId }),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
