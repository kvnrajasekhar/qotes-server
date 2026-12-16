import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DeletionJobSchema } from '../../models/deletionJob.model';
import { MediaModule } from '../../infrastructure/media/media.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { DeletionService } from './deletion.service';
import { DeletionRunner } from './deletion.runner';

@Module({
  imports: [
    MediaModule,
    CacheModule,
    MongooseModule.forFeature([{ name: 'DeletionJob', schema: DeletionJobSchema }]),
  ],
  providers: [DeletionService, DeletionRunner],
  exports: [DeletionService],
})
export class DeletionModule {}
