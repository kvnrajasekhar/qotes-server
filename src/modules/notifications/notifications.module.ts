import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import Notification, { NotificationSchema } from '../../models/notification.model';
import PushToken, { PushTokenSchema } from '../../models/pushToken.model';
import { QuotesModule } from '../quotes/quotes.module';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: Notification.modelName, schema: NotificationSchema },
      { name: PushToken.modelName, schema: PushTokenSchema },
    ]),
    forwardRef(() => QuotesModule),
  ],
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
