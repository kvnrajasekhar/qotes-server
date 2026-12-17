import { Module } from '@nestjs/common';

import { RootController, SystemController } from './system.controller';
import { SystemService } from './system.service';
import { ApiShutdown } from './api-shutdown';

@Module({
  controllers: [RootController, SystemController],
  providers: [SystemService, ApiShutdown],
  exports: [SystemService],
})
export class SystemModule {}
