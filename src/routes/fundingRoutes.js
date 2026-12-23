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

function resolveClientOrigin(req) {
  const originHeader = (req.headers.origin || '').trim().replace(/\/+$/, '');
  const fallback = (process.env.CLIENT_URL || 'http://localhost:5174').trim().replace(/\/+$/, '');
  if (!originHeader) return fallback;

  const configured = [process.env.CLIENT_URL, process.env.ALLOWED_ORIGINS]
    .filter(Boolean)
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configured.includes(originHeader)) return originHeader;
  if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(originHeader)) return originHeader;
  if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(originHeader)) return originHeader;
  if (/^https:\/\/[a-z0-9-]+\.github\.io$/i.test(originHeader)) return originHeader;
  return fallback;
}

function resolveReturnBasePath(req) {
  const raw = typeof req.body?.returnBasePath === 'string' ? req.body.returnBasePath.trim() : '';
  if (!raw || raw === '/') return '';
  if (/^\/[a-zA-Z0-9/_-]+$/.test(raw.replace(/\/+$/, ''))) {
    return raw.replace(/\/+$/, '');
  }
  return '';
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
 * POST /funds/create-checkout-session
 * Creates a Stripe Hosted Checkout Session and returns the redirect URL.
 */
router.post('/funds/create-checkout-session', verifyToken, async (req, res, next) => {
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

    const clientOrigin = resolveClientOrigin(req);
    const returnBasePath = resolveReturnBasePath(req);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: req.user.email,
      line_items: [
        {
          price_data: {
            currency: 'usd',
            product_data: {
              name: 'RedPulse Community Blood Fund',
              description: 'Support emergency blood screening and logistics across Bangladesh',
            },
            unit_amount: Math.round(amount * 100),
          },
          quantity: 1,
        },
      ],
      metadata: {
        donorEmail: req.user.email,
        donorName: req.user.name,
      },
      success_url: `${clientOrigin}${returnBasePath}/funding?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${clientOrigin}${returnBasePath}/funding?canceled=true`,
    });

    res.json({
      url: session.url,
      sessionId: session.id,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /funds/verify-checkout
 * Verifies a completed Stripe Checkout Session and saves the contribution once.
 */
router.post('/funds/verify-checkout', verifyToken, async (req, res, next) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (!sessionId) {
      return res.status(400).json({ message: 'Stripe sessionId is required.' });
    }

    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(503).json({
        message: 'Stripe payment gateway is not configured on the server (missing STRIPE_SECRET_KEY).',
      });
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (!session || session.payment_status !== 'paid') {
      return res.status(400).json({ message: 'Stripe checkout payment is not completed yet.' });
    }

    const fundsCol = getCollection('funds');
    const existing = await fundsCol.findOne({ transactionId: sessionId });
    if (existing) {
      return res.json({
        message: 'Funding contribution already recorded.',
        fund: serializeDoc(existing),
      });
    }

    const verifiedAmount = Number(((session.amount_total || 0) / 100).toFixed(2));
    const fundDoc = {
      userName: req.user.name,
      userEmail: req.user.email,
      userAvatar: req.user.avatar || '',
      amount: verifiedAmount,
      currency: session.currency || 'usd',
      transactionId: sessionId,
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

/**
 * POST /funds/create-payment-intent
 * Creates a Stripe PaymentIntent in USD for inline payment integrations.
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
 * Records a completed Stripe PaymentIntent contribution in the `funds` collection.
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
