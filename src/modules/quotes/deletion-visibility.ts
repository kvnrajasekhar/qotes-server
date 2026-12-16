import { ClientSession, Connection, isObjectIdOrHexString } from 'mongoose';

interface AncestryRow {
  _id: unknown;
  creator?: unknown;
  parentQuoteId?: unknown;
  isRequote?: boolean;
  deletionRequestedAt?: Date;
}

// Bounded by the API page size and the existing 20-ancestor echo contract.
export async function deletionVisible<T extends AncestryRow>(
  db: Connection,
  rows: T[],
  session?: ClientSession,
  lock = false
): Promise<T[]> {
  if (!rows.length) return rows;
  const ancestors = new Map<string, AncestryRow>(rows.map(row => [String(row._id), row]));
  let pending: AncestryRow[] = rows;
  for (let depth = 0; pending.length && depth < 20; depth++) {
    const ids = [
      ...new Set(
        pending
          .filter(row => row.isRequote && isObjectIdOrHexString(row.parentQuoteId))
          .map(row => String(row.parentQuoteId))
      ),
    ].filter(id => !ancestors.has(id));
    if (!ids.length) break;
    pending = await db
      .model('Quote')
      .find({ _id: { $in: ids } })
      .select('_id creator parentQuoteId isRequote deletionRequestedAt')
      .session(session ?? null)
      .lean();
    pending.forEach(row => ancestors.set(String(row._id), row));
  }
  const creatorId = (row: AncestryRow) =>
    String((row.creator as { _id?: unknown })?._id ?? row.creator);
  const creatorIds = [
    ...new Set([...ancestors.values()].filter(row => row.creator).map(creatorId)),
  ];
  const deleting = creatorIds.length
    ? await db
        .model('User')
        .find({ _id: { $in: creatorIds }, deletionRequestedAt: { $exists: true } })
        .select('_id')
        .session(session ?? null)
        .lean()
    : [];
  const deletedCreators = new Set(deleting.map(row => String(row._id)));
  const visible = rows.filter(row => {
    const seen = new Set<string>();
    let current: AncestryRow | undefined = row;
    for (let depth = 0; current && depth <= 20; depth++) {
      const id = String(current._id);
      if (seen.has(id) || current.deletionRequestedAt || deletedCreators.has(creatorId(current)))
        return false;
      seen.add(id);
      if (!current.isRequote) return true;
      current = ancestors.get(String(current.parentQuoteId));
    }
    return false;
  });
  if (lock && session && visible.length) {
    const quotes = await db
      .model('Quote')
      .updateMany(
        { _id: { $in: [...ancestors.keys()] }, deletionRequestedAt: { $exists: false } },
        { $inc: { deletionRevision: 1 } },
        { session }
      );
    if (quotes.matchedCount !== ancestors.size) return [];
    if (creatorIds.length) {
      const users = await db
        .model('User')
        .updateMany(
          { _id: { $in: creatorIds }, deletionRequestedAt: { $exists: false } },
          { $currentDate: { updatedAt: true } },
          { session }
        );
      if (users.matchedCount !== creatorIds.length) return [];
    }
  }
  return visible;
}
