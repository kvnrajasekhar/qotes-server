import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import Quote, { QuoteSchema } from '../../models/quote.model';
import User, { UserSchema } from '../../models/user.model';
import { AuthModule } from '../auth/auth.module';
import { SafetyModule } from '../safety/safety.module';
import { QuoteViewerModule } from '../quotes/quote-viewer.module';

@Module({
  imports: [
    AuthModule,
    SafetyModule,
    QuoteViewerModule,
    MongooseModule.forFeature([
      { name: Quote.modelName, schema: QuoteSchema },
      { name: User.modelName, schema: UserSchema },
    ]),
  ],
  controllers: [SearchController],
  providers: [SearchService],
  exports: [SearchService],
})
export class SearchModule {}
