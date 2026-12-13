import { describe, expect, it, jest } from '@jest/globals';
import { Types } from 'mongoose';
import { hideDependentEchoes } from './echo-deletion.util';

describe('dependent echo deletion policy', () => {
  it('hides every descendant once, tolerates cycles, and preserves text and ancestry', async () => {
    const [root, child, sibling, nested] = Array.from({ length: 4 }, () => new Types.ObjectId());
    const rows = [
      { _id: child, parentQuoteId: root, text: 'Commentary' },
      { _id: sibling, parentQuoteId: root, text: '' },
      { _id: nested, parentQuoteId: child, text: 'Nested commentary' },
      { _id: root, parentQuoteId: nested, text: 'Cycle' },
    ];
    const session = {};
    const sessions: unknown[] = [];
    const quotes = {
      find: ({ parentQuoteId }: { parentQuoteId: { $in: Types.ObjectId[] } }) => ({ select: () => ({ session: (current: unknown) => { sessions.push(current); return { lean: async () => rows.filter(row => parentQuoteId.$in.some(id => id.equals(row.parentQuoteId))) }; } }) }),
      updateMany: jest.fn(async (..._args: unknown[]) => ({})),
    };
    expect(await hideDependentEchoes(quotes as never, [root], session as never)).toEqual([child, sibling, nested]);
    expect(sessions).toEqual([session, session, session]);
    expect(quotes.updateMany).toHaveBeenCalledWith({ _id: { $in: [child, sibling, nested] } }, { $set: { isHiddenBySystem: true } }, { session });
    expect(rows[0]).toMatchObject({ parentQuoteId: root, text: 'Commentary' });
  });
});
