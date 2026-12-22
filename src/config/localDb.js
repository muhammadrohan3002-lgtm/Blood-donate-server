const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LOCAL_DB_PATH = path.join(__dirname, '..', '..', 'data', 'blood-donation-local.json');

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

function assertDevelopmentOnly() {
  if (isProductionOrServerless()) {
    throw new Error('Local JSON storage is restricted to local development and disabled in production/serverless.');
  }
}

function generateHexId() {
  return crypto.randomBytes(12).toString('hex');
}

function normalizeComparable(val) {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(val)) {
    const parsed = Date.parse(val);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return val;
}

function matchesCondition(docValue, condition) {
  if (condition && typeof condition === 'object' && !(condition instanceof Date) && !(condition instanceof RegExp)) {
    if ('$regex' in condition) {
      const regex = new RegExp(condition.$regex, condition.$options || '');
      return regex.test(String(docValue ?? ''));
    }
    if ('$in' in condition && Array.isArray(condition.$in)) {
      return condition.$in.some((item) => String(docValue) === String(item) || docValue === item);
    }
    const left = normalizeComparable(docValue);
    if ('$gte' in condition && !(left >= normalizeComparable(condition.$gte))) return false;
    if ('$lte' in condition && !(left <= normalizeComparable(condition.$lte))) return false;
    if ('$gt' in condition && !(left > normalizeComparable(condition.$gt))) return false;
    if ('$lt' in condition && !(left < normalizeComparable(condition.$lt))) return false;
    if ('$ne' in condition && left === normalizeComparable(condition.$ne)) return false;
    return true;
  }
  return String(docValue) === String(condition) || docValue === condition;
}

function matchesFilter(doc, filter = {}) {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$and' && Array.isArray(condition)) {
      if (!condition.every((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (key === '$or' && Array.isArray(condition)) {
      if (!condition.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (!matchesCondition(doc[key], condition)) return false;
  }
  return true;
}

function sortDocs(docs, sortSpec = {}) {
  const entries = Object.entries(sortSpec);
  if (entries.length === 0) return docs;
  return [...docs].sort((a, b) => {
    for (const [field, dir] of entries) {
      const valA = normalizeComparable(a[field]);
      const valB = normalizeComparable(b[field]);
      if (valA < valB) return dir < 0 ? 1 : -1;
      if (valA > valB) return dir < 0 ? -1 : 1;
    }
    return 0;
  });
}

function readLocalStore() {
  assertDevelopmentOnly();
  if (!fs.existsSync(LOCAL_DB_PATH)) {
    fs.mkdirSync(path.dirname(LOCAL_DB_PATH), { recursive: true });
    fs.writeFileSync(
      LOCAL_DB_PATH,
      JSON.stringify({ users: [], donationRequests: [], funds: [], contacts: [] }, null, 2)
    );
  }
  return JSON.parse(fs.readFileSync(LOCAL_DB_PATH, 'utf8'));
}

function writeLocalStore(store) {
  assertDevelopmentOnly();
  fs.mkdirSync(path.dirname(LOCAL_DB_PATH), { recursive: true });
  fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(store, null, 2));
}

function cloneForStorage(doc) {
  const copy = { ...doc };
  for (const [k, v] of Object.entries(copy)) {
    if (v instanceof Date) copy[k] = v.toISOString();
  }
  return copy;
}

class LocalCollection {
  constructor(name) {
    this.name = name;
  }

  _getAll() {
    const store = readLocalStore();
    return store[this.name] || [];
  }

  _saveAll(items) {
    const store = readLocalStore();
    store[this.name] = items;
    writeLocalStore(store);
  }

  find(filter = {}) {
    let results = this._getAll().filter((doc) => matchesFilter(doc, filter));
    const cursor = {
      sort(sortSpec) {
        results = sortDocs(results, sortSpec);
        return cursor;
      },
      skip(offset) {
        results = results.slice(Number(offset) || 0);
        return cursor;
      },
      limit(count) {
        results = results.slice(0, Number(count) || 0);
        return cursor;
      },
      project() {
        return cursor;
      },
      async toArray() {
        return results;
      },
    };
    return cursor;
  }

  aggregate(pipeline = []) {
    let results = [...this._getAll()];
    for (const stage of pipeline) {
      if (stage.$match) results = results.filter((doc) => matchesFilter(doc, stage.$match));
      if (stage.$sort) results = sortDocs(results, stage.$sort);
      if (typeof stage.$skip === 'number') results = results.slice(stage.$skip);
      if (typeof stage.$limit === 'number') results = results.slice(0, stage.$limit);
      if (stage.$group && stage.$group._id === null && stage.$group.totalAmount?.$sum) {
        const field = stage.$group.totalAmount.$sum.replace(/^\$/, '');
        const totalAmount = results.reduce((sum, doc) => sum + Number(doc[field] || 0), 0);
        results = totalAmount || results.length ? [{ _id: null, totalAmount }] : [];
      }
    }
    return {
      async toArray() {
        return results;
      },
    };
  }

  async findOne(filter = {}) {
    return this._getAll().find((doc) => matchesFilter(doc, filter)) || null;
  }

  async insertOne(doc) {
    const items = this._getAll();
    const record = cloneForStorage({ _id: doc._id || generateHexId(), ...doc });
    items.push(record);
    this._saveAll(items);
    return { insertedId: record._id, acknowledged: true };
  }

  async insertMany(docs) {
    const items = this._getAll();
    const records = docs.map((d) => cloneForStorage({ _id: d._id || generateHexId(), ...d }));
    items.push(...records);
    this._saveAll(items);
    return { insertedCount: records.length, acknowledged: true };
  }

  async updateOne(filter, update) {
    const items = this._getAll();
    const idx = items.findIndex((doc) => matchesFilter(doc, filter));
    if (idx === -1) return { matchedCount: 0, modifiedCount: 0 };

    const target = { ...items[idx] };
    if (update.$set) Object.assign(target, cloneForStorage(update.$set));
    if (update.$inc) {
      for (const [field, amount] of Object.entries(update.$inc)) {
        target[field] = Number(target[field] || 0) + Number(amount);
      }
    }
    items[idx] = target;
    this._saveAll(items);
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async deleteOne(filter) {
    const items = this._getAll();
    const idx = items.findIndex((doc) => matchesFilter(doc, filter));
    if (idx === -1) return { deletedCount: 0 };
    items.splice(idx, 1);
    this._saveAll(items);
    return { deletedCount: 1 };
  }

  async countDocuments(filter = {}) {
    return this._getAll().filter((doc) => matchesFilter(doc, filter)).length;
  }
}

function createLocalDatabase() {
  assertDevelopmentOnly();
  return {
    collection: (name) => new LocalCollection(name),
  };
}

module.exports = {
  createLocalDatabase,
  LOCAL_DB_PATH,
};
