import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import Collection, { CollectionSchema } from '../../models/collections.model';
import CollectionItem, { CollectionItemSchema } from '../../models/collectionItem.model';
import Reaction, { ReactionSchema } from '../../models/reaction.model';
import Quote, { QuoteSchema } from '../../models/quote.model';
import { QuoteViewerService } from './quote-viewer.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Quote.modelName, schema: QuoteSchema },
      { name: Reaction.modelName, schema: ReactionSchema },
      { name: Collection.modelName, schema: CollectionSchema },
      { name: CollectionItem.modelName, schema: CollectionItemSchema },
    ]),
  ],
  providers: [QuoteViewerService],
  exports: [QuoteViewerService],
})
export class QuoteViewerModule {}
