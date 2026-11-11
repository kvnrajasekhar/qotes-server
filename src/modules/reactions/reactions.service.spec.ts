import { describe, expect, it, jest } from "@jest/globals";
import { Model, Types } from "mongoose";
import { IReaction } from "../../models/reaction.model";
import { IQuote } from "../../models/quote.model";
import { ReactionsService } from "./reactions.service";

const userId = new Types.ObjectId().toString();
const quoteId = new Types.ObjectId().toString();

function createService(existingReaction?: Partial<IReaction>) {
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
    aggregate: jest.fn().mockImplementation(() => Promise.resolve([])),
    countDocuments: jest.fn().mockImplementation(() => Promise.resolve(0)),
  };
  const quoteModel = {
    exists: jest
      .fn()
      .mockReturnValueOnce({
        session: jest.fn().mockImplementation(() => Promise.resolve({ _id: quoteId })),
      })
      .mockImplementation(() => Promise.resolve({ _id: quoteId })),
    updateOne: jest.fn().mockImplementation(() => Promise.resolve({ matchedCount: 1 })),
  };

  const service = new ReactionsService(
    reactionModel as unknown as Model<IReaction>,
    quoteModel as unknown as Model<IQuote>,
  );

  return { service, reactionModel, quoteModel, session };
}

describe("ReactionsService", () => {
  it("adds a reaction and increments quote counters", async () => {
    const { service, reactionModel, quoteModel } = createService();

    await expect(service.toggleReaction(userId, quoteId, "insightful")).resolves.toMatchObject({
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

    await expect(service.toggleReaction(userId, quoteId, "clap")).resolves.toMatchObject({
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
      service.toggleReaction(userId, quoteId, "resonant"),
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

  it("rejects unsupported reaction types without starting a transaction", async () => {
    const { service, reactionModel } = createService();

    await expect(
      service.toggleReaction(userId, quoteId, "like"),
    ).rejects.toThrow("Invalid reaction type");
    expect(reactionModel.startSession).not.toHaveBeenCalled();
  });
});
