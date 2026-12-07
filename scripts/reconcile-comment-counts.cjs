require('dotenv').config();
const mongoose = require('mongoose');

async function reconcile() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;
  const comments = db.collection('comments');
  const quotes = db.collection('quotes');
  await comments.createIndex({ author: 1, requestKey: 1 }, {
    unique: true, partialFilterExpression: { requestKey: { $type: 'string' } },
  });
  await comments.createIndex({ quote: 1, parentComment: 1, createdAt: -1, _id: -1 });
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await quotes.updateMany({}, { $set: { commentsCount: 0 } }, { session });
      await comments.updateMany({}, { $set: { repliesCount: 0 } }, { session });
      const live = { isDeleted: { $ne: true } };
      for await (const group of comments.aggregate([
        { $match: live }, { $group: { _id: '$quote', count: { $sum: 1 } } },
      ], { session })) {
        await quotes.updateOne({ _id: group._id }, { $set: { commentsCount: group.count } }, { session });
      }
      for await (const group of comments.aggregate([
        { $match: { ...live, parentComment: { $ne: null } } },
        { $group: { _id: '$parentComment', count: { $sum: 1 } } },
      ], { session })) {
        await comments.updateOne({ _id: group._id }, { $set: { repliesCount: group.count } }, { session });
      }
    });
    console.log('Comment indexes and counters reconciled');
  } finally {
    await session.endSession();
  }
}

reconcile().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
