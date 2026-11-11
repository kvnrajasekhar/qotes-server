import { createLogger, withTraceId } from '../logging/logger';
import { errorResponse } from '../utils/responseFormatter.util';
import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../interfaces/authenticated-request.interface';

const logger = createLogger('request-logger');

const requestLogger = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const startAt = process.hrtime.bigint();
  const userId = req.user?.id || req.user?._id || 'anonymous';

  const traceId =
    (req.headers['x-correlation-id'] as string) ||
    (req.headers['x-trace-id'] as string) ||
    `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  req.traceId = traceId;
  res.setHeader('X-Correlation-ID', traceId);

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startAt) / 1e6;

    withTraceId(traceId, () => {
      logger.info('HTTP request completed', {
        method: req.method,
        url: req.originalUrl,
        statusCode: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
        userId,
        route: req.route?.path || req.originalUrl,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
        referer: req.headers.referer || req.headers.referrer,
      });
    });
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      withTraceId(traceId, () => {
        logger.warn('HTTP request closed before response finished', {
          method: req.method,
          url: req.originalUrl,
          userId,
          ip: req.ip,
        });
      });
    }
  });

  withTraceId(traceId, () => {
    next();
  });
};

const notFoundHandler = (req: AuthenticatedRequest, res: Response) => {
  return errorResponse(res, 404, 'Route not found');
};

const errorHandler = (
  err: unknown,
  req: AuthenticatedRequest,
  res: Response,
  _next: NextFunction
) => {
  const error = err instanceof Error ? err : new Error(String(err));
  const status =
    typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
      ? err.status
      : 500;
  const userId = req.user?.id || req.user?._id || 'anonymous';

  const traceId = req.traceId || 'no-trace';
  withTraceId(traceId, () => {
    logger.error('Unhandled request error', {
      status,
      method: req.method,
      path: req.originalUrl,
      userId,
      error,
    });
  });

  const errors =
    process.env.NODE_ENV === 'production' ? [] : [{ message: error.message, stack: error.stack }];

  return errorResponse(res, status, error.message || 'Internal server error', errors);
};

export { requestLogger, notFoundHandler, errorHandler };
