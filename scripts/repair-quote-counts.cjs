// Default is read-only. Deploy the counter fix before applying a repair.
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const Redis = require('ioredis');

async function main() {
  const apply = process.argv.includes('--apply');
  const userArg = process.argv.find(value => value.startsWith('--user='))?.slice(7);
  if (userArg && !mongoose.isObjectIdOrHexString(userArg)) throw new Error('Invalid user ID');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  if (apply && !process.env.REDIS_URL)
    throw new Error('REDIS_URL is required to invalidate profile caches');
  const connection = await mongoose
    .createConnection(process.env.MONGO_URI, { autoIndex: false, serverSelectionTimeoutMS: 10000 })
    .asPromise();
  let redis;
  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    usersChecked: 0,
    mismatchedUsers: 0,
    repairedUsers: 0,
  };
  try {
    if (apply) {
      redis = new Redis(process.env.REDIS_URL.replace(/^redis:\/\//, 'rediss://'), {
        tls: { rejectUnauthorized: true },
        lazyConnect: true,
        retryStrategy: () => null,
        maxRetriesPerRequest: 0,
        connectTimeout: 10000,
      });
      redis.on('error', () => {});
      await redis.connect();
    }
    const users = connection.db.collection('users');
    const quotes = connection.db.collection('quotes');
    const filter = userArg ? { _id: new mongoose.Types.ObjectId(userArg) } : {};
    for await (const user of users.find(filter, { projection: { 'stats.quoteCount': 1 } })) {
      summary.usersChecked++;
      const count = await quotes.countDocuments({ creator: user._id });
      if (user.stats?.quoteCount !== count) summary.mismatchedUsers++;
      if (!apply) continue;
      const session = await connection.startSession();
      let repaired = false;
      try {
        await session.withTransaction(async () => {
          repaired = false;
          // Serialize with quote writes before taking the count snapshot.
          const locked = await users.updateOne(
            { _id: user._id },
            { $currentDate: { updatedAt: true } },
            { session }
          );
          if (!locked.matchedCount) return;
          const actual = await quotes.countDocuments({ creator: user._id }, { session });
          const result = await users.updateOne(
            { _id: user._id, 'stats.quoteCount': { $ne: actual } },
            { $set: { 'stats.quoteCount': actual } },
            { session }
          );
          repaired = result.modifiedCount > 0;
        });
        if (repaired) summary.repairedUsers++;
      } finally {
        await session.endSession();
      }
      await redis.del(`qotes:user:profile:${user._id}`, `qotes:user:stats:${user._id}`);
    }
    if (apply) {
      // Search results also embed user stats.
      let cursor = '0';
      do {
        const page = await redis.scan(cursor, 'MATCH', 'qotes:search:*', 'COUNT', 100);
        cursor = page[0];
        if (page[1].length) await redis.del(...page[1]);
      } while (cursor !== '0');
    }
    console.log(JSON.stringify(summary));
  } finally {
    redis?.disconnect();
    await connection.close();
  }
}
main().catch(error => {
  console.error('Quote count repair failed:', error.code || error.name);
  process.exitCode = 1;
});
