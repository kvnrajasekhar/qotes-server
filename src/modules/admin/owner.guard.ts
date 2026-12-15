import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

@Injectable()
export class OwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const owner = process.env.MODERATION_OWNER_ID;
    const caller = context.switchToHttp().getRequest().user?.userId;
    if (!owner || !/^[a-f0-9]{24}$/i.test(owner) || owner.toLowerCase() !== caller) {
      throw new ForbiddenException('Owner moderation access required');
    }
    return true;
  }
}
