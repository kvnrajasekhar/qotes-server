import { DeletionModule } from '../deletion/deletion.module';
import { QuoteViewerModule } from './quote-viewer.module';
import { SafetyModule } from '../safety/safety.module';
import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { QuotesController } from './quotes.controller';
import { QuotesService } from './quotes.service';
import { QuoteSchema } from '../../models/quote.model';
import { UserSchema } from '../../models/user.model';
import { NotificationsModule } from '../notifications/notifications.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';

@Module({
  imports: [
    DeletionModule,
    SafetyModule,
    QuoteViewerModule,
    AuthModule,
    MongooseModule.forFeature([
      { name: 'Quote', schema: QuoteSchema },
      { name: 'User', schema: UserSchema },
    ]),
    forwardRef(() => NotificationsModule),
    CacheModule,
  ],
  controllers: [QuotesController],
  providers: [QuotesService],
  exports: [QuotesService],
})
export class QuotesModule {}
