import { VISIBLE_QUOTE } from './quote-visibility';
import { deletionVisible } from './deletion-visibility';
import { unavailableUserIds } from '../safety/visibility.util';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import Collection, { ICollection } from '../../models/collections.model';
import CollectionItem, { ICollectionItem } from '../../models/collectionItem.model';
import Reaction, { IReaction, REACTION_TYPES, ReactionType } from '../../models/reaction.model';
import { IQuote } from '../../models/quote.model';

interface ViewerQuote {
  _id: unknown;
  reactions?: Map<string, number> | Record<string, number>;
  imageUrl?: unknown;
  isRequote?: boolean;
  parentQuoteId?: unknown;
  isHiddenBySystem?: boolean;
  isHiddenByModerator?: boolean;
  deletionRequestedAt?: Date;
  deletionMode?: string;
  deletionRevision?: number;
  parent?: unknown;
  parentQuote?: unknown;
}

interface PublicQuoteCreator {
  _id: Types.ObjectId;
  username: string;
  firstName?: string;
  lastName?: string;
  avatarUrl?: string;
}
type ParentQuote = ViewerQuote &
  Pick<
    IQuote,
    | 'text'
    | 'author'
    | 'category'
    | 'hashtags'
    | 'likes'
    | 'saves'
    | 'requotes'
    | 'commentsCount'
    | 'createdAt'
  > & { creator?: PublicQuoteCreator | null };
type DecoratedQuote<Row extends ViewerQuote> = Omit<
  Row,
  | 'imageUrl'
  | 'parent'
  | 'parentQuote'
  | 'reactions'
  | 'isHiddenByModerator'
  | 'deletionRequestedAt'
  | 'deletionMode'
  | 'deletionRevision'
> & {
  reactions: Record<string, number>;
  userReaction: ReactionType | null;
  isSaved: boolean;
  echoId: string | null;
};
export type QuoteResponse<Row extends ViewerQuote> = DecoratedQuote<Row> & {
  parent?: DecoratedQuote<ParentQuote> | null;
  parentUnavailable?: boolean;
};

const MAX_ECHO_DEPTH = 20;

@Injectable()
export class QuoteViewerService {
  constructor(
    @InjectModel('Quote') private readonly quotes: Model<IQuote>,
    @InjectModel(Reaction.modelName) private readonly reactions: Model<IReaction>,
    @InjectModel(Collection.modelName) private readonly collections: Model<ICollection>,
    @InjectModel(CollectionItem.modelName) private readonly items: Model<ICollectionItem>
  ) {}

  private async echoParents(rows: ViewerQuote[], viewerId?: string) {
    const parents = new Map<string, ParentQuote>();
    let pending = rows
      .filter(row => row.isRequote && row.parentQuoteId)
      .map(row => String(row.parentQuoteId));
    if (!pending.length) return parents;
    const excluded = await unavailableUserIds(this.quotes.db, viewerId);
    const attempted = new Set<string>();
    // shortcut: legacy chains beyond 20 ancestors are unavailable; normalize those chains before raising the limit.
    for (let depth = 0; pending.length && depth < MAX_ECHO_DEPTH; depth++) {
      const ids = [...new Set(pending)].filter(id => !attempted.has(id));
      if (!ids.length) break;
      ids.forEach(id => attempted.add(id));
      const found = await this.quotes
        .find({
          _id: { $in: ids },
          ...VISIBLE_QUOTE,
          creator: { $nin: excluded },
        })
        .populate<{ creator: PublicQuoteCreator | null }>(
          'creator',
          'username firstName lastName avatarUrl'
        )
        .lean();
      pending = [];
      for (const parent of found) {
        parents.set(String(parent._id), parent);
        if (parent.isRequote && parent.parentQuoteId) pending.push(String(parent.parentQuoteId));
      }
    }
    return parents;
  }

  async serialize<T extends ViewerQuote>(
    quotes: T[],
    viewerId?: string
  ): Promise<QuoteResponse<T>[]> {
    quotes = await deletionVisible(this.quotes.db, quotes);
    if (!quotes.length) return [];
    const parents = await this.echoParents(quotes, viewerId);
    const originalFor = (quote: ViewerQuote): ParentQuote | null => {
      const seen = new Set<string>([String(quote._id)]);
      let current: ViewerQuote = quote;
      while (current.isRequote) {
        const id = String(current.parentQuoteId ?? '');
        if (seen.has(id)) return null;
        seen.add(id);
        const parent = parents.get(id);
        if (!parent) return null;
        if (!parent.isRequote) return parent;
        current = parent;
      }
      return null;
    };
    const originals = new Map(
      quotes.filter(row => row.isRequote).map(row => [String(row._id), originalFor(row)])
    );
    const ids = [
      ...new Map(
        [...quotes, ...[...originals.values()].filter(Boolean)].map(row => [
          String(row._id),
          row._id,
        ])
      ).values(),
    ];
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
              ...VISIBLE_QUOTE,
            })
            .select('parentQuoteId')
            .lean(),
        ])
      : [[], [], []];

    const reactionByQuote = new Map(reactions.map(row => [String(row.quote), row.type]));
    const saved = new Set(bookmarks.map(String));
    const echoByQuote = new Map(echoes.map(row => [String(row.parentQuoteId), String(row._id)]));

    const decorate = <Row extends ViewerQuote>({
      imageUrl: _legacyImage,
      isHiddenByModerator: _moderation,
      deletionRequestedAt: _deletionDate,
      deletionMode: _deletionMode,
      deletionRevision: _deletionRevision,
      parent: _parent,
      parentQuote: _parentQuote,
      reactions: counts,
      ...quote
    }: Row) => {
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
    };
    return quotes.map(quote => {
      if (!quote.isRequote) return decorate(quote);
      const original = originals.get(String(quote._id));
      return {
        ...decorate(quote),
        parent: original ? decorate(original) : null,
        parentUnavailable: !original,
      };
    });
  }
}
