import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommentsController, QuoteCommentsController } from './comments.controller';
import { CommentsService } from './comments.service';
import Comment, { CommentSchema } from '../../models/comment.model';
import { QuoteSchema } from '../../models/quote.model';
import { UserSchema } from '../../models/user.model';
import { NotificationSchema } from '../../models/notification.model';
import { AuthModule } from '../auth/auth.module';
import { SafetyModule } from '../safety/safety.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';

@Module({
  imports: [
    AuthModule,
    SafetyModule,
    NotificationsModule,
    CacheModule,
    MongooseModule.forFeature([
      { name: Comment.modelName, schema: CommentSchema },
      { name: 'Quote', schema: QuoteSchema },
      { name: 'User', schema: UserSchema },
      { name: 'Notification', schema: NotificationSchema },
    ]),
  ],
  controllers: [CommentsController, QuoteCommentsController],
  providers: [CommentsService],
  exports: [CommentsService],
})
export class CommentsModule {}
