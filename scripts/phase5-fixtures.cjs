const { ObjectId } = require('mongoose').mongo;
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { digest } = require('./phase5-core.cjs');
const TYPES = ['insightful', 'empowering', 'resonant', 'artistic', 'clap'];

async function seed(db, run, password) {
  if (db.databaseName !== 'qotes_bench_' + run || !/^[a-f0-9]{12}$/.test(run))
    throw Error('Fixture database must match this benchmark run');
  if ((await db.listCollections().toArray()).length) throw Error('Fixture database must be empty');
  const actorsCount = 40,
    userCount = 1000,
    quoteCount = 4000;
  const hash = await bcrypt.hash(password, 10);
  const users = Array.from({ length: userCount }, (_, n) => ({
    _id: new ObjectId(),
    username: 'bench_' + run + '_' + n,
    email: 'bench_' + run + '_' + n + '@example.test',
    password: hash,
    credentialVersion: 0,
    isBanned: false,
    firstName: 'Synthetic',
    lastName: 'Fixture',
    preferences: {},
    createdAt: new Date(),
    stats: { quoteCount: 0, followerCount: 0, followingCount: 0 },
  }));
  const hot = new ObjectId(),
    removed = new ObjectId(),
    child = new ObjectId(),
    nested = new ObjectId();
  const quotes = Array.from({ length: quoteCount }, (_, n) => ({
    _id: n === 0 ? hot : n === 1 ? removed : n === 2 ? child : n === 3 ? nested : new ObjectId(),
    creator: users[n < 1600 ? 0 : 1 + (n % (userCount - 1))]._id,
    text: 'benchmark ' + randomBytes(32).toString('hex'),
    author: 'Synthetic fixture',
    hashtags: ['benchmark'],
    category: 'benchmark',
    createdAt: new Date(Date.now() - n * 1000),
    isHiddenBySystem: false,
    isHiddenByModerator: false,
    isRequote: n === 2 || n === 3,
    ...(n === 2 ? { parentQuoteId: removed } : n === 3 ? { parentQuoteId: child } : {}),
    reactions: {},
    likes: 0,
    saves: 0,
    requotes: n === 1 || n === 2 ? 1 : 0,
    commentsCount: n === 0 ? 2000 : n === 1 ? 125 : 0,
  }));
  const reactions = users.slice(actorsCount).map(user => ({
    _id: new ObjectId(),
    quote: hot,
    user: user._id,
    type: 'clap',
    createdAt: new Date(),
  }));
  quotes[0].reactions.clap = reactions.length;
  const comments = Array.from({ length: 2125 }, (_, n) => ({
    _id: new ObjectId(),
    quote: n < 2000 ? hot : removed,
    author: users[n % userCount]._id,
    text: 'Synthetic benchmark comment',
    isDeleted: false,
    parentComment: null,
    repliesCount: 0,
    createdAt: new Date(Date.now() - n * 1000),
  }));
  const follows = users.slice(1).map(user => ({
    _id: new ObjectId(),
    follower: users[0]._id,
    following: user._id,
    createdAt: new Date(),
  }));
  follows.push(
    ...users.slice(1, actorsCount).map(user => ({
      _id: new ObjectId(),
      follower: user._id,
      following: users[0]._id,
      createdAt: new Date(),
    }))
  );
  const byId = new Map(users.map(user => [String(user._id), user]));
  quotes.forEach(quote => byId.get(String(quote.creator)).stats.quoteCount++);
  follows.forEach(edge => {
    byId.get(String(edge.follower)).stats.followingCount++;
    byId.get(String(edge.following)).stats.followerCount++;
  });
  for (const [name, rows] of Object.entries({ users, quotes, reactions, comments, follows })) {
    for (let n = 0; n < rows.length; n += 500)
      await db.collection(name).insertMany(rows.slice(n, n + 500));
  }
  return {
    actors: users
      .slice(0, actorsCount)
      .map(({ _id, username, email }) => ({ id: String(_id), username, email })),
    hot: String(hot),
    removed: String(removed),
    child: String(child),
    nested: String(nested),
    dataset: {
      users: userCount,
      quotes: quoteCount,
      comments: comments.length,
      reactions: reactions.length,
      follows: follows.length,
      heavyAccountQuotes: 1600,
      virtualAccounts: actorsCount,
    },
  };
}
async function correctness(db) {
  const quotes = await db.collection('quotes').find({}).toArray();
  const users = await db.collection('users').find({}).toArray();
  const reactions = await db
    .collection('reactions')
    .aggregate([{ $group: { _id: { quote: '$quote', type: '$type' }, count: { $sum: 1 } } }])
    .toArray();
  const comments = await db
    .collection('comments')
    .aggregate([
      { $match: { isDeleted: { $ne: true } } },
      { $group: { _id: '$quote', count: { $sum: 1 } } },
    ])
    .toArray();
  const follows = await db.collection('follows').find({}).toArray();
  const breakdown = new Map(
    reactions.map(row => [String(row._id.quote) + ':' + row._id.type, row.count])
  );
  const commentCounts = new Map(comments.map(row => [String(row._id), row.count]));
  let mismatches = 0;
  for (const quote of quotes) {
    for (const type of TYPES)
      if ((quote.reactions?.[type] ?? 0) !== (breakdown.get(String(quote._id) + ':' + type) ?? 0))
        mismatches++;
    if ((quote.commentsCount ?? 0) !== (commentCounts.get(String(quote._id)) ?? 0)) mismatches++;
  }
  for (const user of users) {
    if (
      user.stats.quoteCount !==
      quotes.filter(quote => String(quote.creator) === String(user._id)).length
    )
      mismatches++;
    if (
      user.stats.followingCount !==
      follows.filter(edge => String(edge.follower) === String(user._id)).length
    )
      mismatches++;
    if (
      user.stats.followerCount !==
      follows.filter(edge => String(edge.following) === String(user._id)).length
    )
      mismatches++;
  }
  return {
    passed: mismatches === 0,
    mismatches,
    quotesChecked: quotes.length,
    usersChecked: users.length,
  };
}
async function mongoFingerprint(db) {
  const result = {};
  for (const { name } of (await db.listCollections().toArray()).sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    const rows = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
    result[name] = {
      count: rows.length,
      sha256: digest(rows),
      indexes: (await db.collection(name).listIndexes().toArray()).sort((a, b) =>
        a.name.localeCompare(b.name)
      ),
    };
  }
  return result;
}
async function redisFingerprint(redis) {
  let cursor = '0';
  const keys = new Set();
  do {
    const [next, batch] = await redis.scan(cursor, 'COUNT', 200);
    cursor = next;
    batch.forEach(key => keys.add(key));
  } while (cursor !== '0');
  const entries = [];
  for (const key of [...keys].sort()) {
    const ttl = await redis.pttl(key);
    const expiresAt = ttl < 0 ? null : Date.now() + ttl;
    const type = await redis.type(key);
    if (type === 'none' || ttl === -2) continue;
    const value =
      type === 'string'
        ? await redis.get(key)
        : type === 'hash'
          ? await redis.hgetall(key)
          : type === 'set'
            ? (await redis.smembers(key)).sort()
            : type === 'zset'
              ? await redis.zrange(key, 0, -1, 'WITHSCORES')
              : type === 'list'
                ? await redis.lrange(key, 0, -1)
                : type === 'stream'
                  ? await redis.xrange(key, '-', '+')
                  : null;
    if (value === null && expiresAt !== null && expiresAt <= Date.now()) continue;
    if (value === null) throw Error('Unsupported restore fingerprint type');
    entries.push({ key, type, sha256: digest(value), expiresAt });
  }
  return { keys: entries.length, capturedAt: Date.now(), entries };
}
module.exports = { seed, correctness, mongoFingerprint, redisFingerprint };
