import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { CommentsModule } from '../comments/comments.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { UserSchema } from '../../models/user.model';
import { QuoteSchema } from '../../models/quote.model';
import { reportSchema } from '../../models/report.model';
import { reportStatsSchema } from '../../models/reportStats.model';
import { ModerationActionSchema } from '../../models/moderationAction.model';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { OwnerGuard } from './owner.guard';

@Module({
  imports: [
    AuthModule,
    CommentsModule,
    CacheModule,
    MongooseModule.forFeature([
      { name: 'User', schema: UserSchema },
      { name: 'Quote', schema: QuoteSchema },
      { name: 'Report', schema: reportSchema },
      { name: 'ReportStats', schema: reportStatsSchema },
      { name: 'ModerationAction', schema: ModerationActionSchema },
    ]),
  ],
  controllers: [AdminController],
  providers: [AdminService, OwnerGuard],
  exports: [AdminService],
})
export class AdminModule {}
