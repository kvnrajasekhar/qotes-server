import { AuthModule } from '../auth/auth.module';
import { SafetyModule } from '../safety/safety.module';
import { QuoteViewerModule } from '../quotes/quote-viewer.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';
import Collection, { CollectionSchema } from '../../models/collections.model';
import CollectionItem, { CollectionItemSchema } from '../../models/collectionItem.model';
import Quote, { QuoteSchema } from '../../models/quote.model';
import { CacheModule } from '../../infrastructure/cache/cache.module';

@Module({
  imports: [
    AuthModule,
    SafetyModule,
    QuoteViewerModule,
    MongooseModule.forFeature([
      { name: Collection.modelName, schema: CollectionSchema },
      { name: CollectionItem.modelName, schema: CollectionItemSchema },
      { name: Quote.modelName, schema: QuoteSchema },
    ]),
    CacheModule,
  ],
  controllers: [CollectionsController],
  providers: [CollectionsService],
  exports: [CollectionsService],
})
export class CollectionsModule {}
