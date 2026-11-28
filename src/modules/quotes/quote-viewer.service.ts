import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import Collection, { ICollection } from '../../models/collections.model';
import CollectionItem, { ICollectionItem } from '../../models/collectionItem.model';
import Reaction, { IReaction, REACTION_TYPES } from '../../models/reaction.model';
import { IQuote } from '../../models/quote.model';

@Injectable()
export class QuoteViewerService {
  constructor(
    @InjectModel('Quote') private readonly quotes: Model<IQuote>,
    @InjectModel(Reaction.modelName) private readonly reactions: Model<IReaction>,
    @InjectModel(Collection.modelName) private readonly collections: Model<ICollection>,
    @InjectModel(CollectionItem.modelName) private readonly items: Model<ICollectionItem>
  ) {}

  async serialize<
    T extends {
      _id: unknown;
      reactions?: Map<string, number> | Record<string, number>;
      imageUrl?: unknown;
    },
  >(quotes: T[], viewerId?: string) {
    if (!quotes.length) return [];
    const ids = quotes.map(quote => quote._id);
    const [reactions, bookmarks, echoes] = viewerId
      ? await Promise.all([
          this.reactions
            .find({ user: viewerId, quote: { $in: ids } })
            .select('quote type')
            .lean(),
          this.collections
            .findOne({ owner: viewerId, isDefault: true })
            .lean()
            .then(collection =>
              collection
                ? this.items.distinct('quoteId', {
                    collectionId: collection._id,
                    quoteId: { $in: ids },
                  })
                : []
            ),
          this.quotes
            .find({
              creator: viewerId,
              parentQuoteId: { $in: ids },
              isRequote: true,
              isHiddenBySystem: { $ne: true },
            })
            .select('parentQuoteId')
            .lean(),
        ])
      : [[], [], []];

    const reactionByQuote = new Map(reactions.map(row => [String(row.quote), row.type]));
    const saved = new Set(bookmarks.map(String));
    const echoByQuote = new Map(echoes.map(row => [String(row.parentQuoteId), String(row._id)]));

    return quotes.map(({ imageUrl: _legacyImage, reactions: counts, ...quote }) => {
      const id = String(quote._id);
      const reaction = reactionByQuote.get(id);
      return {
        ...quote,
        reactions: Object.fromEntries(
          REACTION_TYPES.map(type => [
            type,
            (counts instanceof Map ? counts.get(type) : counts?.[type]) ?? 0,
          ])
        ),
        userReaction: reaction && REACTION_TYPES.includes(reaction) ? reaction : null,
        isSaved: saved.has(id),
        echoId: echoByQuote.get(id) ?? null,
      };
    });
  }
}
