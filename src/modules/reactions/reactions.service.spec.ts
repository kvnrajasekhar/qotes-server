import { SafetyService } from '../safety/safety.service';
import { describe, expect, it, jest } from "@jest/globals";
import { Model, Types } from "mongoose";
import { IReaction } from "../../models/reaction.model";
import { IQuote } from "../../models/quote.model";
import { IReactionToggle } from "../../models/reactionToggle.model";
import { ReactionsService } from "./reactions.service";

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));

const userId = new Types.ObjectId().toString();
const quoteId = new Types.ObjectId().toString();

function createService(existingReaction?: Partial<IReaction>, priorToggle?: Record<string, unknown> | null, owner = userId) {
  const session = {
    withTransaction: jest.fn(async (callback: () => Promise<void>) => callback()),
    endSession: jest.fn(),
  };
  const notifications = { create: jest.fn(async (..._args: unknown[]) => [{ recipient: owner }]), deleteMany: jest.fn(async (..._args: unknown[]) => ({})) };
  const reactionModel = {
    db: { model: (name: string) => name === 'User' ? { updateOne: async () => ({ matchedCount: 1 }) } : notifications },
    startSession: jest.fn().mockImplementation(() => Promise.resolve(session)),
    findOne: jest.fn().mockReturnValue({
      session: jest.fn().mockImplementation(() => Promise.resolve(existingReaction || null)),
    }),
    create: jest.fn().mockImplementation(() => Promise.resolve([])),
    deleteOne: jest.fn().mockImplementation(() => Promise.resolve({ deletedCount: 1 })),
    updateOne: jest.fn().mockImplementation(() => Promise.resolve({ matchedCount: 1 })),
    aggregate: jest.fn().mockReturnValue({ session: async () => [] }),
    countDocuments: jest.fn().mockImplementation(() => Promise.resolve(0)),
  };
  const quoteModel = {
    findOne: jest.fn(() => {
      const q = { select: () => q, session: () => q, lean: async () => ({ _id: quoteId, creator: owner, reactions: { clap: 7 } }) };
      return q;
    }),
    exists: jest.fn().mockImplementation(() => Promise.resolve({ _id: quoteId })),
    findOneAndUpdate: jest.fn((_filter: unknown, update: { $inc: Record<string, number> }, _options?: unknown) => {
      const reactions: Record<string, number> = existingReaction ? { [existingReaction.type!]: 1 } : {};
      for (const [key, value] of Object.entries(update.$inc)) { const type = key.split('.')[1]; reactions[type] = (reactions[type] ?? 0) + value; }
      return { select: () => ({ lean: async () => ({ reactions }) }) };
    }),
  };
  const toggleModel = {
    findOne: jest.fn().mockReturnValue({ session: () => ({ lean: async () => priorToggle ?? null }) }),
    create: jest.fn(),
    updateOne: jest.fn(),
  };

  const safety = {
    unavailableUserIds: async () => [],
    assertCanInteract: jest.fn<(user: string, target: string) => Promise<void>>(),
    lockActiveUser: jest.fn(), assertQuoteAvailable: jest.fn(),
  };
  const cache = { emitQuoteUpdated: jest.fn() };
  const service = new ReactionsService(
    reactionModel as unknown as Model<IReaction>,
    quoteModel as unknown as Model<IQuote>,
    toggleModel as unknown as Model<IReactionToggle>,
    safety as unknown as SafetyService,
    cache as never,
  );

  return { service, reactionModel, quoteModel, toggleModel, session, safety, notifications, cache };
}

describe("ReactionsService", () => {
  it('reads the stored quote counters without aggregating reactions', async () => {
    const { service, reactionModel } = createService();
    expect(await service.getReactionBreakdown(quoteId)).toMatchObject({ total: 7, breakdown: { clap: 7 } });
    expect(reactionModel.aggregate).not.toHaveBeenCalled();
  });
  it("adds a reaction and increments quote counters", async () => {
    const { service, reactionModel, quoteModel } = createService();

    await expect(service.toggleReaction(userId, quoteId, "insightful", "intent-key-01")).resolves.toMatchObject({
      action: "added",
      userReaction: "insightful",
      total: 1,
    });

    expect(reactionModel.aggregate).not.toHaveBeenCalled();
    expect(reactionModel.create).toHaveBeenCalledWith(
      [
        {
          quote: expect.any(Types.ObjectId),
          user: expect.any(Types.ObjectId),
          type: "insightful",
        },
      ],
      expect.objectContaining({ session: expect.any(Object) }),
    );
    expect(quoteModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: expect.any(Types.ObjectId), deletionRequestedAt: { $exists: false }, isHiddenBySystem: { $ne: true }, isHiddenByModerator: { $ne: true } },
      { $inc: { "reactions.insightful": 1 } },
      expect.objectContaining({ session: expect.any(Object) }),
    );
  });

  it("removes the selected reaction and decrements its counters", async () => {
    const { service, reactionModel, quoteModel } = createService({
      _id: new Types.ObjectId(),
      type: "clap",
    });

    await expect(service.toggleReaction(userId, quoteId, "clap", "intent-key-02")).resolves.toMatchObject({
      action: "removed",
      userReaction: null,
      total: 0,
    });

    expect(reactionModel.deleteOne).toHaveBeenCalled();
    expect(quoteModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: expect.any(Types.ObjectId), deletionRequestedAt: { $exists: false }, isHiddenBySystem: { $ne: true }, isHiddenByModerator: { $ne: true } },
      { $inc: { "reactions.clap": -1 } },
      expect.objectContaining({ session: expect.any(Object) }),
    );
  });

  it("switches the existing reaction type and adjusts both counters", async () => {
    const { service, reactionModel, quoteModel } = createService({
      _id: new Types.ObjectId(),
      type: "clap",
    });

    await expect(
      service.toggleReaction(userId, quoteId, "resonant", "intent-key-03"),
    ).resolves.toMatchObject({
      action: "updated",
      userReaction: "resonant",
    });

    expect(reactionModel.updateOne).toHaveBeenCalled();
    expect(quoteModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: expect.any(Types.ObjectId), deletionRequestedAt: { $exists: false }, isHiddenBySystem: { $ne: true }, isHiddenByModerator: { $ne: true } },
      {
        $inc: {
          "reactions.clap": -1,
          "reactions.resonant": 1,
        },
      },
      expect.objectContaining({ session: expect.any(Object) }),
    );
  });

  it("does not create a reaction when the quote creator is blocked", async () => {
    const { service, safety, reactionModel } = createService();
    safety.assertCanInteract.mockRejectedValue(new Error("Interaction blocked"));

    await expect(service.toggleReaction(userId, quoteId, "clap", "intent-key-04")).rejects.toThrow("Interaction blocked");
    expect(reactionModel.create).not.toHaveBeenCalled();
  });

  it("rejects unsupported reaction types without starting a transaction", async () => {
    const { service, reactionModel } = createService();

    await expect(
      service.toggleReaction(userId, quoteId, "like", "intent-key-05"),
    ).rejects.toThrow("Invalid reaction type");
    expect(reactionModel.startSession).not.toHaveBeenCalled();
  });

  it("replays the original result when a toggle request is retried with its key", async () => {
    const response = { quoteId, userReaction: "clap", action: "added", breakdown: {}, total: 1 };
    const { service, reactionModel } = createService(undefined, {
      type: "clap",
      response,
    });

    await expect(service.toggleReaction(userId, quoteId, "clap", "intent-key-06")).resolves.toEqual(response);
    expect(reactionModel.create).not.toHaveBeenCalled();
  });

  it("toggles without an Idempotency-Key by skipping ReactionToggle lookup and persistence", async () => {
    const { service, reactionModel, toggleModel } = createService();

    await expect(service.toggleReaction(userId, quoteId, "clap")).resolves.toMatchObject({
      action: "added",
      userReaction: "clap",
      total: 1,
    });

    expect(reactionModel.create).toHaveBeenCalledTimes(1);
    expect(toggleModel.findOne).not.toHaveBeenCalled();
    expect(toggleModel.create).not.toHaveBeenCalled();
    expect(toggleModel.updateOne).not.toHaveBeenCalled();
  });
});


describe('reaction Activity consistency', () => {
  it('updates one inbox event for another writer and removes it when the reaction is removed', async () => {
    const before = process.env.NOTIFICATIONS_ENABLED;
    process.env.NOTIFICATIONS_ENABLED = 'true';
    try {
      const owner = new Types.ObjectId().toString();
      const added = createService(undefined, null, owner);
      await added.service.toggleReaction(userId, quoteId, 'insightful', 'activity-key-01');
      expect(added.notifications.create).toHaveBeenCalledWith([expect.objectContaining({ recipient: owner, sender: userId, type: 'LIKE_QUOTE', metadata: { reactionType: 'insightful' } })], { session: added.session });
      const removed = createService({ _id: new Types.ObjectId(), type: 'clap' }, null, owner);
      await removed.service.toggleReaction(userId, quoteId, 'clap', 'activity-key-02');
      expect(removed.notifications.deleteMany).toHaveBeenCalled();
      expect(removed.notifications.create).not.toHaveBeenCalled();
      const replay = createService(undefined, { type: 'clap', response: { action: 'added' } }, owner);
      await replay.service.toggleReaction(userId, quoteId, 'clap', 'activity-key-03');
      expect(replay.cache.emitQuoteUpdated).not.toHaveBeenCalled();
      expect(added.cache.emitQuoteUpdated).toHaveBeenCalledWith(quoteId);
      expect(replay.notifications.create).not.toHaveBeenCalled();
      expect(replay.notifications.deleteMany).not.toHaveBeenCalled();
    } finally { if (before === undefined) delete process.env.NOTIFICATIONS_ENABLED; else process.env.NOTIFICATIONS_ENABLED = before; }
  });
});
