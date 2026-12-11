import { BadRequestException } from '@nestjs/common';
import { isObjectIdOrHexString } from 'mongoose';

/**
 * Cursor Utility for consistent cursor-based pagination
 * Supports single-field and compound cursors with proper encoding/decoding
 */

export interface CursorData {
  [key: string]: string | number | Date;
}

/**
 * Encode cursor data to a base64 string
 * @param data - Object containing cursor fields (e.g., { createdAt, id })
 * @returns Base64 encoded string
 */
export function encodeCursor(data: CursorData): string {
  const jsonString = JSON.stringify(data);
  return Buffer.from(jsonString).toString('base64');
}

/**
 * Decode base64 cursor string to object
 * @param cursor - Base64 encoded cursor string
 * @returns Decoded cursor data object
 */
export function decodeCursor(cursor: string): CursorData {
  const jsonString = Buffer.from(cursor, 'base64').toString('utf-8');
  return JSON.parse(jsonString);
}

/**
 * Build MongoDB query from cursor for single-field pagination
 * @param cursor - Cursor string or null
 * @param field - Field name to paginate on (e.g., 'createdAt', '_id')
 * @param direction - Sort direction: -1 for descending, 1 for ascending
 * @returns MongoDB query object
 */
export type CursorQuery = Record<string, unknown>;

export function buildCursorQuery(
  cursor: string | null,
  field: string,
  direction: -1 | 1 = -1
): CursorQuery {
  if (!cursor) return {};

  let decoded: CursorData;
  try {
    decoded = decodeCursor(cursor);
    if (field === '_id' && !isObjectIdOrHexString(decoded?._id)) throw new Error('Invalid ID');
    if (
      field === 'createdAt' &&
      (typeof decoded?.createdAt !== 'string' || Number.isNaN(Date.parse(decoded.createdAt)))
    )
      throw new Error('Invalid timestamp');
  } catch (cause) {
    throw new BadRequestException('Invalid cursor', { cause });
  }
  const value = decoded[field];

  if (direction === -1) {
    return { [field]: { $lt: value } };
  } else {
    return { [field]: { $gt: value } };
  }
}

/**
 * Build MongoDB query from cursor for compound pagination (tie-breaker)
 * @param cursor - Cursor string or null
 * @param fields - Array of field names in sort order (e.g., ['createdAt', '_id'])
 * @param directions - Array of sort directions matching fields
 * @returns MongoDB query object with $or for tie-breaking
 */
export function buildCompoundCursorQuery(
  cursor: string | null,
  fields: string[],
  directions: (-1 | 1)[]
): CursorQuery {
  if (!cursor) return {};

  const decoded = decodeCursor(cursor);
  const query: CursorQuery = { $or: [] };

  // Build compound query for tie-breaking
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    const direction = directions[i];
    const value = decoded[field];

    const condition: CursorQuery = {};

    // Add equality conditions for all previous fields
    for (let j = 0; j < i; j++) {
      condition[fields[j]] = decoded[fields[j]];
    }

    // Add inequality condition for current field
    condition[field] = direction === -1 ? { $lt: value } : { $gt: value };

    (query.$or as unknown[]).push(condition);
  }

  return query;
}

export function buildQuoteCursorQuery(cursor?: string | null): CursorQuery {
  if (!cursor) return {};
  try {
    const { createdAt, _id, id } = decodeCursor(cursor);
    if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
      throw new Error('Invalid cursor timestamp');
    }
    const quoteId = _id ?? id;
    if (quoteId === undefined) return { createdAt: { $lt: createdAt } };
    if (!isObjectIdOrHexString(quoteId)) throw new Error('Invalid cursor quote ID');
    return {
      $or: [{ createdAt: { $lt: createdAt } }, { createdAt, _id: { $lt: quoteId } }],
    };
  } catch (cause) {
    throw new BadRequestException('Invalid quote cursor', { cause });
  }
}

/**
 * Extract next cursor from results
 * @param results - Array of results
 * @param limit - Original limit requested
 * @param fields - Fields to include in cursor (for compound cursors)
 * @returns Next cursor string or null
 */
export function getNextCursor(
  results: unknown[],
  limit: number,
  fields: string[] = ['createdAt']
): string | null {
  if (results.length <= limit) return null;

  const lastItem = results[results.length - 1] as Record<string, CursorData[string]>;
  const cursorData: CursorData = {};

  fields.forEach(field => {
    cursorData[field] = lastItem[field];
  });

  return encodeCursor(cursorData);
}

/**
 * Standard pagination response structure
 */
export interface PaginationResponse {
  cursor: string | null;
  hasMore: boolean;
}

/**
 * Process paginated results - removes extra item and builds pagination response
 * @param results - Results array with limit + 1 items
 * @param limit - Original limit requested
 * @param cursorFields - Fields to include in next cursor
 * @returns Object with results and pagination info
 */
export function processPaginatedResults<T>(
  results: T[],
  limit: number,
  cursorFields: string[] = ['createdAt']
): { data: T[]; pagination: PaginationResponse } {
  const hasMore = results.length > limit;
  const data = hasMore ? results.slice(0, limit) : results;

  return {
    data,
    pagination: {
      cursor:
        hasMore && data.length > 0
          ? encodeCursor(
              cursorFields.reduce((acc, field) => {
                const item = data[data.length - 1] as unknown as Record<string, unknown>;
                acc[field] = item[field] as string | number | Date;
                return acc;
              }, {} as CursorData)
            )
          : null,
      hasMore,
    },
  };
}
