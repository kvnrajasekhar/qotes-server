const { MongoClient, ObjectId } = require('mongoose').mongo;
const TYPES = ['insightful', 'empowering', 'resonant', 'artistic', 'clap'];

// Read-only by default. Apply one quote per transaction so live reaction writes conflict/retry safely.
async function inspectQuote(db, quote, session, apply) {
  const rows = await db
    .collection('reactions')
    .aggregate(
      [
        { $match: { quote: quote._id, type: { $in: TYPES } } },
        { $group: { _id: '$type', count: { $sum: 1 } } },
      ],
      { session }
    )
    .toArray();
  const counts = Object.fromEntries(
    TYPES.map(type => [type, rows.find(row => row._id === type)?.count ?? 0])
  );
  const changed = TYPES.some(type => Number(quote.reactions?.[type] ?? 0) !== counts[type]);
  if (changed && apply)
    await db
      .collection('quotes')
      .updateOne(
        { _id: quote._id },
        { $set: { reactions: counts }, $inc: { deletionRevision: 1 } },
        { session }
      );
  return changed;
}

async function main() {
  if (!process.env.MONGO_URI)
    throw Error('Set MONGO_URI explicitly; this command does not load .env');
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply' && !arg.startsWith('--after=')))
    throw Error('Usage: node scripts/reconcile-reaction-counts.cjs [--apply] [--after=ObjectId]');
  const after = args.find(arg => arg.startsWith('--after='))?.slice(8);
  if (after && !/^[a-f0-9]{24}$/i.test(after)) throw Error('Invalid --after ID');
  const apply = args.includes('--apply');
  const client = new MongoClient(process.env.MONGO_URI);
  let scanned = 0,
    mismatches = 0,
    checkpoint;
  try {
    await client.connect();
    const db = client.db();
    for await (const row of db
      .collection('quotes')
      .find(after ? { _id: { $gt: new ObjectId(after) } } : {}, {
        projection: { _id: 1, reactions: 1 },
      })
      .sort({ _id: 1 })
      .batchSize(100)) {
      let changed;
      if (apply) {
        const session = client.startSession();
        try {
          changed = await session.withTransaction(async () => {
            const current = await db.collection('quotes').findOne({ _id: row._id }, { session });
            return current ? inspectQuote(db, current, session, true) : false;
          });
        } finally {
          await session.endSession();
        }
      } else changed = await inspectQuote(db, row, undefined, false);
      scanned++;
      mismatches += Number(changed);
      checkpoint = String(row._id);
      if (scanned % 100 === 0)
        console.log(JSON.stringify({ scanned, mismatches, checkpoint, apply }));
    }
    console.log(JSON.stringify({ scanned, mismatches, checkpoint, apply }));
  } finally {
    await client.close();
  }
}

module.exports = { inspectQuote };
if (require.main === module)
  main().catch(() => {
    console.error(
      'Reaction audit/repair failed; retain the last completed checkpoint and inspect database availability'
    );
    process.exitCode = 1;
  });
