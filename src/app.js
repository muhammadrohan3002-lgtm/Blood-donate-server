require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { connectDB, isLocalDbMode } = require('./config/db');
const { initBetterAuth, getAuthNodeHandler, isGoogleAuthConfigured } = require('./config/auth');
const { router: authRoutes } = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const donorRoutes = require('./routes/donorRoutes');
const donationRequestRoutes = require('./routes/donationRequestRoutes');
const fundingRoutes = require('./routes/fundingRoutes');
const statsRoutes = require('./routes/statsRoutes');

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = Array.from(
  new Set(
    [process.env.CLIENT_URL, process.env.ALLOWED_ORIGINS]
      .filter(Boolean)
      .flatMap((entry) => entry.split(','))
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  )
);

const corsOptions = {
  origin: (origin, callback) => {
    const normalizedOrigin = origin ? origin.replace(/\/+$/, '') : '';
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }
    if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(normalizedOrigin)) {
      return callback(null, true);
    }
    if (/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalizedOrigin)) {
      return callback(null, true);
    }
    const corsError = new Error('Not allowed by CORS');
    corsError.status = 403;
    return callback(corsError);
  },
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['set-auth-token'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

app.get('/favicon.ico', (req, res) => res.status(204).end());

let initPromise = null;

async function ensureReady() {
  if (initPromise) {
    try {
      await initPromise;
      await connectDB();
      return;
    } catch {
      initPromise = null;
    }
  }
  initPromise = (async () => {
    await connectDB();
    await initBetterAuth();
  })().catch((err) => {
    initPromise = null;
    throw err;
  });
  return initPromise;
}

// Mount Better Auth handler BEFORE express.json() so raw request bodies are preserved.
app.all('/api/auth/*', async (req, res, next) => {
  try {
    await ensureReady();
    const handler = getAuthNodeHandler();
    return handler(req, res);
  } catch (err) {
    next(err);
  }
});

app.use(express.json());

app.use(async (req, res, next) => {
  try {
    await ensureReady();
    next();
  } catch (err) {
    next(err);
  }
});

app.get('/', (req, res) => {
  res.json({
    service: 'RedPulse – Blood Donation Platform API',
    status: 'running',
    auth: 'better-auth',
    googleAuthEnabled: isGoogleAuthConfigured(),
    databaseMode: isLocalDbMode() ? 'local-fallback' : 'mongodb',
    timestamp: new Date().toISOString(),
  });
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    auth: 'better-auth',
    googleAuthEnabled: isGoogleAuthConfigured(),
    databaseMode: isLocalDbMode() ? 'local-fallback' : 'mongodb',
  });
});

app.use(authRoutes);
app.use(userRoutes);
app.use(donorRoutes);
app.use(donationRequestRoutes);
app.use(fundingRoutes);
app.use(statsRoutes);

app.use((req, res) => {
  res.status(404).json({ message: `Route ${req.method} ${req.originalUrl} not found.` });
});

app.use((err, req, res, next) => {
  console.error('[RedPulse Server Error]', err.message);
  res.status(err.status || 500).json({
    message: err.message || 'Internal server error.',
  });
});

module.exports = { app, ensureReady };
