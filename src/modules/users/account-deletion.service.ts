import { Injectable } from '@nestjs/common';
import { DeletionService } from '../deletion/deletion.service';

@Injectable()
export class AccountDeletionService {
  constructor(private readonly deletion: DeletionService) {}
  async delete(userId: string) {
    await this.deletion.requestAccount(userId);
  }
}
