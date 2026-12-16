import { Injectable, Logger, OnModuleDestroy, OnApplicationBootstrap } from '@nestjs/common';
import { DeletionService } from './deletion.service';

@Injectable()
export class DeletionRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeletionRunner.name);
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running?: Promise<void>;
  constructor(private readonly deletion: DeletionService) {}
  onApplicationBootstrap() {
    this.schedule(5000);
  }
  private schedule(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick();
    }, delay);
    this.timer.unref();
  }
  private async tick() {
    let busy = false;
    try {
      busy = await this.deletion.processNext();
    } catch {
      this.logger.error('Deletion cleanup failed; checkpoint retained for retry');
    }
    this.schedule(busy ? 100 : 5000);
  }
  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
