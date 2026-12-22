const { connectDB } = require('./db');
const { VALID_BLOOD_GROUPS } = require('./constants');

const AUTH_CACHE_KEY = '__redPulseBetterAuthCache';

function getAuthCache() {
  if (!globalThis[AUTH_CACHE_KEY]) {
    globalThis[AUTH_CACHE_KEY] = {
      auth: null,
      handler: null,
      fromNodeHeaders: null,
      initPromise: null,
    };
  }
  return globalThis[AUTH_CACHE_KEY];
}

function getBetterAuthSecret() {
  const secret = (
    process.env.BETTER_AUTH_SECRET ||
    process.env.JWT_SECRET ||
    process.env.ACCESS_TOKEN_SECRET ||
    ''
  ).trim();
  if (!secret) {
    throw new Error('BETTER_AUTH_SECRET is not configured in server environment variables.');
  }
  return secret;
}

function getBetterAuthBaseUrl() {
  const explicit = (process.env.BETTER_AUTH_URL || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`.replace(/\/+$/, '');
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`.replace(/\/+$/, '');
  }
  return `http://localhost:${process.env.PORT || 5001}`;
}

function getTrustedOrigins() {
  const configured = [process.env.CLIENT_URL, process.env.ALLOWED_ORIGINS]
    .filter(Boolean)
    .flatMap((entry) => entry.split(','))
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const dynamicVercel = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null;

  return Array.from(
    new Set([
      ...configured,
      dynamicVercel,
      'http://localhost:5174',
      'http://localhost:5173',
      'http://127.0.0.1:5174',
      'http://localhost:*',
      'http://127.0.0.1:*',
      'https://*.vercel.app',
    ].filter(Boolean))
  );
}

function getGoogleAuthInfo() {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (!clientId) {
    return { enabled: false, mode: 'none', clientId: '' };
  }
  return {
    enabled: true,
    mode: clientSecret ? 'oauth-redirect' : 'one-tap',
    clientId,
  };
}

function isGoogleAuthConfigured() {
  return getGoogleAuthInfo().enabled;
}

function shouldUseCrossSiteCookies() {
  const baseUrl = getBetterAuthBaseUrl();
  return baseUrl.startsWith('https://');
}

/**
 * Initializes (or returns the warm cached instance of) Better Auth backed by MongoDB.
 */
async function initBetterAuth() {
  const cache = getAuthCache();
  if (cache.auth && cache.handler) {
    return cache;
  }
  if (cache.initPromise) {
    return cache.initPromise;
  }

  cache.initPromise = (async () => {
    const { db, client, isLocalFallback } = await connectDB();
    if (isLocalFallback || !client) {
      throw new Error(
        'Better Auth requires a MongoDB connection (set MONGODB_URI in server .env).'
      );
    }

    const [
      { betterAuth },
      { mongodbAdapter },
      { toNodeHandler, fromNodeHeaders },
      { bearer, oneTap, oneTimeToken },
      { APIError, createAuthMiddleware },
    ] = await Promise.all([
      import('better-auth'),
      import('better-auth/adapters/mongodb'),
      import('better-auth/node'),
      import('better-auth/plugins'),
      import('better-auth/api'),
    ]);

    const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
    const socialProviders =
      googleClientId && googleClientSecret
        ? {
            google: {
              clientId: googleClientId,
              clientSecret: googleClientSecret,
              prompt: 'select_account',
            },
          }
        : undefined;

    const useCrossSiteCookies = shouldUseCrossSiteCookies();

    const auth = betterAuth({
      appName: 'RedPulse',
      baseURL: getBetterAuthBaseUrl(),
      basePath: '/api/auth',
      secret: getBetterAuthSecret(),
      database: mongodbAdapter(db, {
        client,
        transaction: false,
      }),
      trustedOrigins: getTrustedOrigins(),
      user: {
        modelName: 'users',
        fields: {
          image: 'avatar',
        },
        additionalFields: {
          bloodGroup: {
            type: 'string',
            required: false,
            defaultValue: '',
          },
          district: {
            type: 'string',
            required: false,
            defaultValue: '',
          },
          upazila: {
            type: 'string',
            required: false,
            defaultValue: '',
          },
          role: {
            type: 'string',
            required: false,
            defaultValue: 'donor',
            input: false,
          },
          status: {
            type: 'string',
            required: false,
            defaultValue: 'active',
            input: false,
          },
        },
      },
      emailAndPassword: {
        enabled: true,
        autoSignIn: false,
        minPasswordLength: 6,
      },
      socialProviders,
      account: {
        accountLinking: {
          enabled: true,
          trustedProviders: ['google'],
        },
      },
      hooks: {
        before: createAuthMiddleware(async (ctx) => {
          if (ctx.path !== '/sign-up/email') return;
          const body = ctx.body || {};

          if (typeof body.name !== 'string' || body.name.trim().length < 2) {
            throw new APIError('BAD_REQUEST', {
              message: 'Name must be at least 2 characters.',
            });
          }
          if (!VALID_BLOOD_GROUPS.includes(body.bloodGroup)) {
            throw new APIError('BAD_REQUEST', {
              message: 'Please select a valid blood group.',
            });
          }
          if (typeof body.district !== 'string' || !body.district.trim()) {
            throw new APIError('BAD_REQUEST', {
              message: 'District is required.',
            });
          }
          if (typeof body.upazila !== 'string' || !body.upazila.trim()) {
            throw new APIError('BAD_REQUEST', {
              message: 'Upazila is required.',
            });
          }
          const confirm = body.confirm_password ?? body.confirmPassword;
          if (confirm !== undefined && body.password !== confirm) {
            throw new APIError('BAD_REQUEST', {
              message: 'Passwords do not match.',
            });
          }

          return {
            context: {
              body: {
                ...body,
                name: body.name.trim(),
                district: body.district.trim(),
                upazila: body.upazila.trim(),
                image:
                  typeof (body.image ?? body.avatar) === 'string'
                    ? String(body.image ?? body.avatar).trim()
                    : '',
              },
            },
          };
        }),
      },
      plugins: [
        bearer(),
        oneTimeToken(),
        ...(googleClientId ? [oneTap({ clientId: googleClientId })] : []),
      ],
      ...(useCrossSiteCookies
        ? {
            advanced: {
              defaultCookieAttributes: {
                sameSite: 'none',
                secure: true,
                httpOnly: true,
              },
            },
          }
        : {}),
    });

    cache.auth = auth;
    cache.handler = toNodeHandler(auth);
    cache.fromNodeHeaders = fromNodeHeaders;
    return cache;
  })();

  try {
    return await cache.initPromise;
  } catch (err) {
    cache.initPromise = null;
    throw err;
  }
}

function getBetterAuthInstance() {
  const cache = getAuthCache();
  if (!cache.auth) {
    throw new Error('Better Auth is not initialized yet. Call initBetterAuth() first.');
  }
  return cache.auth;
}

function getAuthNodeHandler() {
  const cache = getAuthCache();
  if (!cache.handler) {
    throw new Error('Better Auth handler is not initialized yet.');
  }
  return cache.handler;
}

async function getSessionFromNodeHeaders(nodeHeaders) {
  const { auth, fromNodeHeaders } = await initBetterAuth();
  return auth.api.getSession({
    headers: fromNodeHeaders(nodeHeaders),
  });
}

async function generateOneTimeTokenFromNodeHeaders(nodeHeaders) {
  const { auth, fromNodeHeaders } = await initBetterAuth();
  return auth.api.generateOneTimeToken({
    headers: fromNodeHeaders(nodeHeaders),
  });
}

module.exports = {
  initBetterAuth,
  getBetterAuthInstance,
  getAuthNodeHandler,
  getSessionFromNodeHeaders,
  generateOneTimeTokenFromNodeHeaders,
  isGoogleAuthConfigured,
  getGoogleAuthInfo,
  getBetterAuthBaseUrl,
};
