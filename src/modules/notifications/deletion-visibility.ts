import { Connection, isObjectIdOrHexString } from 'mongoose';
import { deletionVisible } from '../quotes/deletion-visibility';

interface Notice {
  referenceType?: string;
  referenceId?: unknown;
  metadata?: Record<string, unknown> | Map<string, unknown>;
}

export async function deletionVisibleNotices<T extends Notice>(
  db: Connection,
  rows: T[]
): Promise<T[]> {
  const commentIds = rows
    .filter(row => row.referenceType === 'Comment')
    .map(row => row.referenceId);
  const comments = commentIds.length
    ? await db
        .model('Comment')
        .find({ _id: { $in: commentIds } })
        .select('_id quote isDeleted')
        .lean()
    : [];
  const commentQuotes = new Map(
    comments.filter(row => !row.isDeleted).map(row => [String(row._id), String(row.quote)])
  );
  const metadata = (row: T, key: string) =>
    row.metadata instanceof Map ? row.metadata.get(key) : row.metadata?.[key];
  const references = rows.map(row =>
    [
      ...(row.referenceType === 'Quote' ? [row.referenceId] : []),
      ...(row.referenceType === 'Comment'
        ? [commentQuotes.get(String(row.referenceId)) ?? 'missing']
        : []),
      ...[metadata(row, 'quoteId'), metadata(row, 'originalQuoteId')].filter(
        value => value != null
      ),
    ].map(String)
  );
  const ids = [...new Set(references.flat().filter(isObjectIdOrHexString))];
  const quotes = ids.length
    ? await db
        .model('Quote')
        .find({ _id: { $in: ids } })
        .lean()
    : [];
  const visible = new Set((await deletionVisible(db, quotes)).map(row => String(row._id)));
  return rows.filter((_row, index) => references[index].every(id => visible.has(id)));
}
