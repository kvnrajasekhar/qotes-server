import { refreshCookieOptions, webAuthCookieMode } from './config/web-auth';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { connectToDatabase } from './config/database';
import { connectKafka } from './infrastructure/kafka/config/kafka.config';
import initTopics from './infrastructure/kafka/initTopics';
import { initializeSocket } from './modules/notifications/notification.socket';
import logger from './shared/utils/logger.util';
import { ResponseInterceptor } from './shared/interceptors/response.interceptor';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { requestLogger } from './shared/middlewares/logger.middleware';
import { observeRequest } from './shared/observability/metrics';
import cookieParser from 'cookie-parser';
import { corsOrigins, transportSecurity } from './config/launch';
import { mountLaunchPages } from './modules/system/launch-pages';
import { createApiValidationPipe } from './shared/validation/api-validation.pipe';
import { JwtStrategy } from './modules/auth/strategies/jwt.strategy';
import { RedisThrottlerStorage } from './shared/guards/redis-throttler.storage';

async function bootstrap() {
  logger.info('Starting application bootstrap', {
    service: 'bootstrap',
    env: process.env.NODE_ENV || 'development',
  });

  refreshCookieOptions(); // Fail before serving traffic if the web hosting contract is unsafe.
  await connectToDatabase();
  logger.info('Database connection ready', { service: 'bootstrap' });

  const app = await NestFactory.create(AppModule, {
    logger: ['log', 'error', 'warn', 'debug', 'verbose'],
  });

  const origins = corsOrigins();
  const expressApp = app.getHttpAdapter().getInstance();
  if (process.env.TRUST_PROXY) {
    expressApp.set(
      'trust proxy',
      process.env.TRUST_PROXY.split(',').map(value => value.trim())
    );
  } else if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    expressApp.set('trust proxy', 1);
  }
  expressApp.disable('x-powered-by');
  app.use(transportSecurity(origins));
  app.enableCors({
    origin: origins.includes('*') ? true : origins,
    credentials: webAuthCookieMode() !== 'native-only',
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Client-Platform',
      'X-Refresh-Token',
      'Idempotency-Key',
    ],
  });

  mountLaunchPages(expressApp);

  app.use(cookieParser());
  app.use(requestLogger);
  app.use(observeRequest);

  app.useGlobalPipes(createApiValidationPipe());

  // Apply global response interceptor for consistent API responses
  app.useGlobalInterceptors(new ResponseInterceptor());

  // Apply global exception filter for standardized error handling
  app.useGlobalFilters(new HttpExceptionFilter());

  app.enableShutdownHooks(['SIGTERM', 'SIGINT']);
  const port = process.env.PORT || 3000;
  const server = await app.listen(port, '0.0.0.0');

  logger.info('HTTP server started', {
    port,
    env: process.env.NODE_ENV || 'development',
  });

  // Initialize Socket.IO
  initializeSocket(
    server,
    app.get(JwtStrategy),
    new RedisThrottlerStorage(app.get('REDIS_CLIENT'))
  );

  // Start optional Kafka messaging
  if (process.env.ENABLE_KAFKA === 'true') {
    try {
      logger.info('Starting optional Kafka messaging', { service: 'kafka' });
      await connectKafka();
      await initTopics();
      logger.info('Kafka messaging is ready', { service: 'kafka' });
    } catch (err) {
      logger.error('Kafka is unavailable; API will continue without async messaging', {
        service: 'kafka',
        error: err,
      });
    }
  } else {
    logger.info('Kafka messaging skipped; set ENABLE_KAFKA=true to enable it', {
      service: 'kafka',
      env: process.env.NODE_ENV || 'development',
    });
  }
}

bootstrap().catch((err: Error) => {
  logger.error('Failed to start API server', { error: err, stack: err.stack });
  process.exit(1);
});
