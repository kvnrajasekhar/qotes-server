import { deletionVisible } from '../quotes/deletion-visibility';
import { VISIBLE_QUOTE } from '../quotes/quote-visibility';
import { unavailableUserIds } from '../safety/visibility.util';
import { buildQuoteCursorQuery, processPaginatedResults } from '../../shared/utils/cursor.util';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isObjectIdOrHexString, Model } from 'mongoose';

import UserContentPreference, {
  IUserContentPreference,
} from '../../models/userContentPreference.model';
import type { NotInterestedDto } from './preferences.dto';

@Injectable()
export class PreferencesService {
  constructor(
    @InjectModel(UserContentPreference.modelName)
    private preferenceModel: Model<IUserContentPreference>
  ) {}

  async list(userId: string, cursor?: string) {
    const rows = await this.preferenceModel
      .find({ userId, ...buildQuoteCursorQuery(cursor) })
      .sort({ createdAt: -1, _id: -1 })
      .limit(21)
      .lean();
    const { data, pagination } = processPaginatedResults(rows, 20, ['createdAt', '_id']);
    const unavailable = await unavailableUserIds(this.preferenceModel.db, userId);
    const authors = await this.preferenceModel.db
      .model('User')
      .find({
        isBanned: { $ne: true },
        _id: {
          $in: data
            .filter(row => row.type === 'AUTHOR' && isObjectIdOrHexString(row.targetId))
            .map(row => row.targetId),
        },
      })
      .select('username')
      .lean();
    const candidates = await this.preferenceModel.db
      .model('Quote')
      .find({
        ...VISIBLE_QUOTE,
        creator: { $nin: unavailable },
        _id: {
          $in: data
            .filter(row => row.type === 'QUOTE' && isObjectIdOrHexString(row.targetId))
            .map(row => row.targetId),
        },
      })
      .select('text creator isRequote parentQuoteId deletionRequestedAt')
      .lean();
    const quotes = await deletionVisible(this.preferenceModel.db, candidates);
    return {
      preferences: data.map(row => ({
        ...row,
        label:
          row.type === 'AUTHOR'
            ? '@' +
              (authors.find(user => String(user._id) === row.targetId)?.username ??
                'Unavailable writer')
            : row.type === 'QUOTE'
              ? (quotes.find(quote => String(quote._id) === row.targetId)?.text ??
                'Unavailable quote')
              : '#' + row.targetId.replace(/^#/, ''),
      })),
      pagination,
    };
  }

  async remove(userId: string, id: string) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Invalid preference ID');
    await this.preferenceModel.deleteOne({ _id: id, userId });
    return { removed: true };
  }

  async savePreference({ userId, type, targetId, reason }: NotInterestedDto & { userId: string }) {
    if (type !== 'TAG' && !isObjectIdOrHexString(targetId)) {
      throw new BadRequestException('Invalid target ID');
    }
    if (type !== 'TAG') targetId = targetId.toLowerCase();

    return this.preferenceModel.db.transaction(async session => {
      const active = await this.preferenceModel.db
        .model('User')
        .updateOne(
          { _id: userId, isBanned: { $ne: true } },
          { $currentDate: { updatedAt: true } },
          { session, timestamps: false }
        );
      if (!active.matchedCount) throw new UnauthorizedException('User account is unavailable');
      if (type !== 'TAG') {
        const target = await this.preferenceModel.db
          .model(type === 'QUOTE' ? 'Quote' : 'User')
          .updateOne(
            { _id: targetId },
            { $currentDate: { updatedAt: true } },
            { session, timestamps: false }
          );
        if (!target.matchedCount) throw new NotFoundException('Preference target not found');
      }
      return this.preferenceModel.updateOne(
        { userId, type, targetId },
        { $set: { reason }, $setOnInsert: { userId, type, targetId } },
        { upsert: true, session }
      );
    });
  }
}
