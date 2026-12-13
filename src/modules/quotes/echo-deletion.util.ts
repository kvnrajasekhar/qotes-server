import { ClientSession, Model, Types } from 'mongoose';
import { IQuote } from '../../models/quote.model';

export async function hideDependentEchoes(
  quotes: Model<IQuote>,
  roots: Types.ObjectId[],
  session: ClientSession
) {
  const seen = new Set(roots.map(String));
  let pending = roots;
  const descendants: Types.ObjectId[] = [];
  while (pending.length) {
    const children = await quotes
      .find({ parentQuoteId: { $in: pending } })
      .select('_id')
      .session(session)
      .lean();
    pending = [];
    for (const child of children) {
      if (seen.has(String(child._id))) continue;
      seen.add(String(child._id));
      pending.push(child._id);
      descendants.push(child._id);
    }
  }
  if (descendants.length)
    await quotes.updateMany(
      { _id: { $in: descendants } },
      { $set: { isHiddenBySystem: true } },
      { session }
    );
  return descendants;
}
