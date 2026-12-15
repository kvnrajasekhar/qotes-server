import { describe, expect, it, jest } from '@jest/globals';
import { createRequire } from 'module';
const { auditQuoteAncestry } = createRequire(__filename)('../../../scripts/audit-quote-ancestry.cjs');

describe('read-only ancestry audit', () => {
  it('counts malformed originals with a bounded sample and never writes', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ _id: String(i), parentQuoteId: 'parent' }));
    const project = jest.fn((_fields: object) => (async function* () { yield* rows; })());
    const quotes = {
      find: jest.fn((_filter: object) => ({ project })),
      countDocuments: jest.fn(async (_filter: object) => 2),
    };
    const report = await auditQuoteAncestry(quotes);
    expect(report.originalsWithParent.count).toBe(25);
    expect(report.originalsWithParent.sample).toHaveLength(20);
    expect(report.echoesWithoutParent).toBe(2);
    expect(quotes.find).toHaveBeenCalledWith({ isRequote: { $ne: true }, parentQuoteId: { $ne: null } });
    expect(quotes.countDocuments).toHaveBeenCalledWith({ isRequote: true, parentQuoteId: null });
  });
});
