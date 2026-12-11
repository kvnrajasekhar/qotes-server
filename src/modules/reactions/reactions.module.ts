import { CacheModule } from '../../infrastructure/cache/cache.module';
import { SafetyModule } from '../safety/safety.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';

import { AuthModule } from '../auth/auth.module';
import { ReactionsController } from './reactions.controller';
import { ReactionsService } from './reactions.service';
import Reaction, { ReactionSchema } from '../../models/reaction.model';
import ReactionToggle, { ReactionToggleSchema } from '../../models/reactionToggle.model';
import Quote, { QuoteSchema } from '../../models/quote.model';

@Module({
  imports: [
    CacheModule,
    SafetyModule,
    AuthModule,
    ThrottlerModule,
    MongooseModule.forFeature([
      { name: Reaction.modelName, schema: ReactionSchema },
      { name: ReactionToggle.modelName, schema: ReactionToggleSchema },
      { name: Quote.modelName, schema: QuoteSchema },
    ]),
  ],
  controllers: [ReactionsController],
  providers: [ReactionsService],
  exports: [ReactionsService],
})
export class ReactionsModule {}
