import { expect, it, jest } from '@jest/globals';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { inspectQuote } = require('../../../scripts/reconcile-reaction-counts.cjs');
it('audits without writes and repairs only known reaction counters inside the caller transaction', async () => {
  const updateOne = jest.fn(async (..._args: unknown[]) => ({}));
  const aggregate = jest.fn((..._args: unknown[]) => ({ toArray: async () => [{ _id: 'clap', count: 3 }] }));
  const db = { collection: (name: string) => name === 'reactions' ? { aggregate } : { updateOne } };
  const quote = { _id: 'fixture', reactions: { clap: 9 } };
  expect(await inspectQuote(db, quote, undefined, false)).toBe(true);
  expect(updateOne).not.toHaveBeenCalled();
  const session = {};
  expect(await inspectQuote(db, quote, session, true)).toBe(true);
  expect(updateOne).toHaveBeenCalledWith({ _id: 'fixture' }, { $set: { reactions: { insightful: 0, empowering: 0, resonant: 0, artistic: 0, clap: 3 } }, $inc: { deletionRevision: 1 } }, { session });
});
