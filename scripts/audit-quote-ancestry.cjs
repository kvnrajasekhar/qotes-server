const mongoose = require('mongoose');

async function auditQuoteAncestry(quotes) {
  let count = 0;
  const sample = [];
  const rows = quotes
    .find({ isRequote: { $ne: true }, parentQuoteId: { $ne: null } })
    .project({ _id: 1, parentQuoteId: 1, isHiddenBySystem: 1 });
  for await (const row of rows) {
    count++;
    if (sample.length < 20) sample.push(row);
  }
  return {
    originalsWithParent: { count, sample },
    echoesWithoutParent: await quotes.countDocuments({ isRequote: true, parentQuoteId: null }),
  };
}

if (require.main === module) {
  void (async () => {
    if (!process.env.MONGO_URI)
      throw new Error('Set MONGO_URI explicitly for the database to audit');
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    console.log(
      JSON.stringify(await auditQuoteAncestry(mongoose.connection.db.collection('quotes')), null, 2)
    );
  })()
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}

module.exports = { auditQuoteAncestry };
