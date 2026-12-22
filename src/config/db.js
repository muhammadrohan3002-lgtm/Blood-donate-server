const { MongoClient, ObjectId, ServerApiVersion } = require('mongodb');

const CACHE_KEY = '__bloodDonationDbCache';

function getCache() {
  if (!globalThis[CACHE_KEY]) {
    globalThis[CACHE_KEY] = {
      mongoClient: null,
      activeDb: null,
      connectPromise: null,
      usingLocalFallback: false,
      indexesEnsured: false,
    };
  }
  return globalThis[CACHE_KEY];
}

function isProductionOrServerless() {
  return (
    process.env.NODE_ENV === 'production' ||
    Boolean(
      process.env.VERCEL ||
        process.env.VERCEL_ENV ||
        process.env.VERCEL_REGION ||
        process.env.NOW_REGION ||
        process.env.AWS_LAMBDA_FUNCTION_NAME ||
        process.env.RENDER
    ) ||
    __dirname.startsWith('/var/task')
  );
}

function parseDbId(id) {
  if (!id) return null;
  const strId = String(id);
  if (getCache().usingLocalFallback) return strId;
  return /^[a-fA-F0-9]{24}$/.test(strId) && ObjectId.isValid(strId) ? new ObjectId(strId) : strId;
}

function serializeDoc(doc) {
  if (!doc) return null;
  return {
    ...doc,
    _id: doc._id ? String(doc._id) : doc._id,
  };
}

/**
 * Connects to MongoDB Atlas (reusing client across warm serverless invocations)
 * and ensures required unique/query indexes exist.
 */
async function connectDB() {
  const cache = getCache();
  if (cache.activeDb) {
    return {
      db: cache.activeDb,
      client: cache.mongoClient,
      isLocalFallback: cache.usingLocalFallback,
    };
  }
  if (cache.connectPromise) {
    return cache.connectPromise;
  }

  cache.connectPromise = (async () => {
    const uri = (process.env.MONGODB_URI || '').trim();
    const dbName = (process.env.DB_NAME || 'bloodDonationDB').trim();

    if (uri) {
      const client = new MongoClient(uri, {
        serverApi: {
          version: ServerApiVersion.v1,
          strict: true,
          deprecationErrors: true,
        },
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
      });

      try {
        await client.connect();
        const db = client.db(dbName);
        await db.command({ ping: 1 });

        if (!cache.indexesEnsured) {
          await db.collection('users').createIndex({ email: 1 }, { unique: true });
          await db.collection('donationRequests').createIndex({ createdAt: -1 });
          await db.collection('donationRequests').createIndex({ requesterEmail: 1, createdAt: -1 });
          await db.collection('donationRequests').createIndex({ donationStatus: 1, createdAt: -1 });
          cache.indexesEnsured = true;
        }

        client.on('close', () => {
          cache.mongoClient = null;
          cache.activeDb = null;
          cache.indexesEnsured = false;
        });

        cache.mongoClient = client;
        cache.activeDb = db;
        cache.usingLocalFallback = false;
        return { db: cache.activeDb, client: cache.mongoClient, isLocalFallback: false };
      } catch (err) {
        await client.close().catch(() => {});
        cache.mongoClient = null;
        cache.activeDb = null;
        throw err;
      }
    }

    if (isProductionOrServerless()) {
      const configError = new Error('MONGODB_URI is required in production and serverless deployments.');
      configError.status = 500;
      throw configError;
    }

    const { createLocalDatabase } = require('./localDb');
    cache.usingLocalFallback = true;
    cache.activeDb = createLocalDatabase();
    return { db: cache.activeDb, client: null, isLocalFallback: true };
  })();

  try {
    return await cache.connectPromise;
  } finally {
    cache.connectPromise = null;
  }
}

async function closeDB() {
  const cache = getCache();
  if (cache.mongoClient) {
    await cache.mongoClient.close();
  }
  cache.mongoClient = null;
  cache.activeDb = null;
  cache.connectPromise = null;
  cache.usingLocalFallback = false;
  cache.indexesEnsured = false;
}

function getCollection(name) {
  const cache = getCache();
  if (!cache.activeDb) {
    throw new Error('Database is not connected yet. Call connectDB() first.');
  }
  return cache.activeDb.collection(name);
}

function isLocalDbMode() {
  return getCache().usingLocalFallback;
}

module.exports = {
  connectDB,
  closeDB,
  getCollection,
  parseDbId,
  serializeDoc,
  isLocalDbMode,
  isProductionOrServerless,
};
