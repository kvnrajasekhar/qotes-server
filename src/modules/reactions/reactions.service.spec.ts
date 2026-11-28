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

function createService(existingReaction?: Partial<IReaction>, priorToggle?: Record<string, unknown> | null) {
  const session = {
    withTransaction: jest.fn(async (callback: () => Promise<void>) => callback()),
    endSession: jest.fn(),
  };
  const reactionModel = {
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
    findOne: jest.fn().mockReturnValue({
      select: () => ({ session: () => ({ lean: async () => ({ _id: quoteId, creator: userId }) }) }),
    }),
    exists: jest.fn().mockImplementation(() => Promise.resolve({ _id: quoteId })),
    updateOne: jest.fn().mockImplementation(() => Promise.resolve({ matchedCount: 1 })),
  };
  const toggleModel = {
    findOne: jest.fn().mockReturnValue({ session: () => ({ lean: async () => priorToggle ?? null }) }),
    create: jest.fn(),
    updateOne: jest.fn(),
  };

  const safety = {
    assertCanInteract: jest.fn<(user: string, target: string) => Promise<void>>(),
    lockActiveUser: jest.fn(),
  };
  const service = new ReactionsService(
    reactionModel as unknown as Model<IReaction>,
    quoteModel as unknown as Model<IQuote>,
    toggleModel as unknown as Model<IReactionToggle>,
    safety as unknown as SafetyService,
  );

  return { service, reactionModel, quoteModel, toggleModel, session, safety };
}

describe("ReactionsService", () => {
  it("adds a reaction and increments quote counters", async () => {
    const { service, reactionModel, quoteModel } = createService();

    await expect(service.toggleReaction(userId, quoteId, "insightful", "intent-key-01")).resolves.toMatchObject({
      action: "added",
      userReaction: "insightful",
      total: 0,
    });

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
    expect(quoteModel.updateOne).toHaveBeenCalledWith(
      { _id: expect.any(Types.ObjectId) },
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
    });

    expect(reactionModel.deleteOne).toHaveBeenCalled();
    expect(quoteModel.updateOne).toHaveBeenCalledWith(
      { _id: expect.any(Types.ObjectId) },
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
    expect(quoteModel.updateOne).toHaveBeenCalledWith(
      { _id: expect.any(Types.ObjectId) },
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
});
