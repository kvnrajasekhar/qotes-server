import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

interface FieldError {
  field: string;
  message: string;
}

function isFieldError(value: unknown): value is FieldError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'field' in value &&
    typeof value.field === 'string' &&
    'message' in value &&
    typeof value.message === 'string'
  );
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return response.end();

    const duplicate =
      typeof exception === 'object' &&
      exception !== null &&
      'code' in exception &&
      exception.code === 11000;
    const httpException = exception instanceof HttpException ? exception : undefined;
    const status =
      httpException?.getStatus() ??
      (duplicate ? HttpStatus.CONFLICT : HttpStatus.INTERNAL_SERVER_ERROR);
    const body = httpException?.getResponse();
    const details = typeof body === 'object' && body !== null ? body : {};
    const errors =
      'errors' in details && Array.isArray(details.errors)
        ? details.errors.filter(isFieldError)
        : [];
    let message = httpException?.message ?? 'Resource already exists';

    if (status === HttpStatus.INTERNAL_SERVER_ERROR) {
      const frames =
        exception instanceof Error ? exception.stack?.split('\n').slice(1).join('\n') : undefined;
      this.logger.error('Unhandled HTTP error', frames);
      message = 'Internal server error';
    }

    const retryAfter = Number(response.getHeader('Retry-After'));
    response.status(status).json({
      success: false,
      statusCode: status,
      message,
      errors,
      ...(status === HttpStatus.TOO_MANY_REQUESTS && Number.isFinite(retryAfter)
        ? { meta: { retryAfter } }
        : {}),
    });
  }
}
