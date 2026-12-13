import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { diskStorage, MulterError } from 'multer';
import { randomUUID } from 'crypto';
import { open, unlink } from 'fs/promises';
import { catchError } from 'rxjs/operators';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const avatarUploadOptions: MulterOptions = {
  storage: diskStorage({
    destination: './uploads',
    filename: (_req, _file, done) => done(null, randomUUID()),
  }),
  limits: {
    fileSize: MAX_AVATAR_BYTES,
    files: 1,
    fields: 10,
    parts: 11,
    fieldSize: 16 * 1024,
    fieldNameSize: 100,
  },
  fileFilter: (_req, file, done) => {
    if (!['image/jpeg', 'image/png'].includes(file.mimetype))
      return done(new BadRequestException('Avatar must be a JPEG or PNG image'), false);
    done(null, true);
  },
};

export async function validateAvatar(file: Express.Multer.File) {
  const handle = await open(file.path, 'r');
  try {
    const { size } = await handle.stat();
    if (size > MAX_AVATAR_BYTES) throw new PayloadTooLargeException('Avatar must not exceed 5 MB');
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const png =
      bytesRead === 24 &&
      header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      header.toString('ascii', 12, 16) === 'IHDR';
    const jpeg = bytesRead >= 3 && header[0] === 255 && header[1] === 216 && header[2] === 255;
    if (!((file.mimetype === 'image/png' && png) || (file.mimetype === 'image/jpeg' && jpeg)))
      throw new BadRequestException('Avatar content must match its JPEG or PNG type');
    // Cloudinary decodes and resizes the image before its URL can be persisted.
  } finally {
    await handle.close();
  }
}

@Injectable()
export class CleanupAvatarUpload implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return next.handle().pipe(
      catchError(async error => {
        if (request.file?.path) await unlink(request.file.path).catch(() => {});
        if (error instanceof MulterError) {
          if (error.code === 'LIMIT_FILE_SIZE')
            throw new PayloadTooLargeException('Avatar must not exceed 5 MB');
          throw new BadRequestException(error.message);
        }
        throw error;
      })
    );
  }
}

export function unknownAvatarCommit(error: {
  hasErrorLabel?: (label: string) => boolean;
  errorLabels?: string[];
}) {
  return typeof error?.hasErrorLabel === 'function'
    ? error.hasErrorLabel('UnknownTransactionCommitResult')
    : error?.errorLabels?.includes('UnknownTransactionCommitResult') === true;
}
