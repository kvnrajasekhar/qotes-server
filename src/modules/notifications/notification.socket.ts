import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import notificationService from './notification.service';
import { SOCKET_EVENTS } from './notification.constants';
import { corsOrigins } from '../../config/launch';
import type { JwtStrategy } from '../auth/strategies/jwt.strategy';
import type { RedisThrottlerStorage } from '../../shared/guards/redis-throttler.storage';

export interface NotificationSocket extends Socket {
  userId?: string;
  username?: string;
}

function payloadId(data: unknown, field: string): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const value = (data as Record<string, unknown>)[field];
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value) ? value.toLowerCase() : null;
}

let io: Server | null = null;

const initializeSocket = (
  server: HttpServer,
  auth: Pick<JwtStrategy, 'authenticateSocket'>,
  limits: Pick<RedisThrottlerStorage, 'increment'>
): Server => {
  if (io) {
    console.warn('Socket.IO already initialized');
    return io;
  }

  const origins = corsOrigins();
  io = new Server(server, {
    cors: {
      origin: origins.includes('*') ? '*' : origins,
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 4096,
  });

  io.use(async (socket: NotificationSocket, next) => {
    const token = socket.handshake.auth.token;

    if (!token || typeof token !== 'string' || token.length > 4096) {
      return next(new Error('Authentication error: Token missing'));
    }

    try {
      const user = await auth.authenticateSocket(token);
      const hits = await limits.increment('socket:connect:' + user.userId, 60000);
      if (hits.totalHits > 10) return next(new Error('Too many socket connections'));
      socket.userId = user.userId;
      socket.username = user.username;
      next();
    } catch {
      next(new Error('Authentication error: Invalid token'));
    }
  });

  io.on('connection', (socket: Socket & { userId?: string; username?: string }) => {
    if ((notificationService.getUserSocketMap().get(socket.userId)?.size ?? 0) >= 5) {
      socket.emit('error', { message: 'Too many active socket connections' });
      socket.disconnect(true);
      return;
    }
    const token: string = socket.handshake.auth.token;
    socket.use((packet, next) => {
      void (async () => {
        const hits = await limits.increment('socket:events:' + socket.userId, 60000);
        if (hits.totalHits > 30) {
          socket.emit('error', {
            message: 'Too many socket requests',
            retryAfter: hits.timeToExpire,
          });
          next(new Error('Too many socket requests'));
          socket.disconnect(true);
          return;
        }
        const [event, data] = packet;
        if (
          (event === SOCKET_EVENTS.REGISTER_USER && payloadId(data, 'userId') === socket.userId) ||
          (event === SOCKET_EVENTS.NOTIFICATION_READ && payloadId(data, 'notificationId'))
        ) {
          try {
            await auth.authenticateSocket(token);
          } catch {
            socket.disconnect(true);
            return next(new Error('Authentication error: Invalid token'));
          }
          next();
        } else {
          socket.emit('error', { message: 'Invalid socket request' });
          next(new Error('Invalid socket request'));
        }
      })().catch(() => {
        socket.emit('error', { message: 'Socket service temporarily unavailable' });
        next(new Error('Socket service temporarily unavailable'));
      });
    });
    // Recheck idle connections across replicas so they stop receiving notifications after revocation.
    const recheck = setInterval(() => {
      void auth.authenticateSocket(token).catch(() => socket.disconnect(true));
    }, 15000).unref();
    void Promise.resolve(socket.join('user:' + socket.userId))
      .then(() => notificationService.emitUnreadCount(socket.userId))
      .catch(() => socket.disconnect(true));
    console.log(`User connected: ${socket.userId}, Socket ID: ${socket.id}`);

    notificationService.registerUserSocket(socket.userId, socket.id);

    socket.emit(SOCKET_EVENTS.USER_REGISTERED, {
      userId: socket.userId,
      socketId: socket.id,
    });

    socket.on(SOCKET_EVENTS.REGISTER_USER, (data: unknown) => {
      if (payloadId(data, 'userId') === socket.userId) {
        notificationService.registerUserSocket(socket.userId, socket.id);
        void notificationService.emitUnreadCount(socket.userId).catch(() => {
          socket.emit('error', { message: 'Failed to load unread count' });
        });
      }
    });

    socket.on(SOCKET_EVENTS.NOTIFICATION_READ, async (data: unknown) => {
      try {
        const id = payloadId(data, 'notificationId');
        if (!id) {
          socket.emit('error', { message: 'Invalid socket request' });
          return;
        }
        await notificationService.markAsRead(id, socket.userId);
      } catch (error: unknown) {
        console.error('Error handling notification:read:', error);
        socket.emit('error', {
          message: 'Failed to mark notification as read',
        });
      }
    });

    socket.on('disconnect', (reason: string) => {
      clearInterval(recheck);
      console.log(
        `User disconnected: ${socket.userId}, Socket ID: ${socket.id}, Reason: ${reason}`
      );
      notificationService.unregisterUserSocket(socket.userId, socket.id);
    });

    socket.on('error', (error: Error) => {
      console.error(`Socket error for user ${socket.userId}:`, error);
    });
  });

  console.log('Socket.IO server initialized');
  return io;
};

const getIO = (): Server | null => {
  return io;
};

export { initializeSocket, getIO };
