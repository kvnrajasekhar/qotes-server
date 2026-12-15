import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserPageDto } from '../../shared/validation/cursor-page.dto';

export class ReportQueueDto extends UserPageDto {
  @IsOptional()
  @IsIn(['PENDING', 'RESOLVED'])
  status?: 'PENDING' | 'RESOLVED';
}
export class ModerationDecisionDto {
  @IsIn([
    'DISMISS',
    'HIDE_QUOTE',
    'RESTORE_QUOTE',
    'REMOVE_COMMENT',
    'SUSPEND_USER',
    'RESTORE_USER',
  ])
  action:
    | 'DISMISS'
    | 'HIDE_QUOTE'
    | 'RESTORE_QUOTE'
    | 'REMOVE_COMMENT'
    | 'SUSPEND_USER'
    | 'RESTORE_USER';

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;
}
