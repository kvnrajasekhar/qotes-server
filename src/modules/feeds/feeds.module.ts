import { QuoteViewerModule } from '../quotes/quote-viewer.module';
import { SafetyModule } from '../safety/safety.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { FeedsController } from './feeds.controller';
import { FeedsService } from './feeds.service';
import { QuoteSchema } from '../../models/quote.model';
import { FollowSchema } from '../../models/follow.model';
import { UserSchema } from '../../models/user.model';
import { userContentPreferenceSchema } from '../../models/userContentPreference.model';
import { CacheModule } from '../../infrastructure/cache/cache.module';

@Module({
  imports: [
    SafetyModule,
    QuoteViewerModule,
    AuthModule,
    MongooseModule.forFeature([
      { name: 'Quote', schema: QuoteSchema },
      { name: 'Follow', schema: FollowSchema },
      { name: 'User', schema: UserSchema },
      { name: 'UserContentPreference', schema: userContentPreferenceSchema },
    ]),
    CacheModule,
  ],
  controllers: [FeedsController],
  providers: [FeedsService],
  exports: [FeedsService],
})
export class FeedsModule {}
