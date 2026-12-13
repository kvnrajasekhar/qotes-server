import { IsIn, IsOptional } from 'class-validator';
import { UserPageDto } from '../../shared/validation/cursor-page.dto';
export class NotificationsPageDto extends UserPageDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  unreadOnly?: string;
}
