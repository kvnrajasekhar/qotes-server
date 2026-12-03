import { Injectable, BadRequestException } from '@nestjs/common';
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

  async savePreference({ userId, type, targetId, reason }: NotInterestedDto & { userId: string }) {
    if (type !== 'TAG' && !isObjectIdOrHexString(targetId)) {
      throw new BadRequestException('Invalid target ID');
    }
    if (type !== 'TAG') targetId = targetId.toLowerCase();

    return await this.preferenceModel.updateOne(
      { userId, type, targetId },
      {
        $set: { reason, updatedAt: new Date() },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  }
}
