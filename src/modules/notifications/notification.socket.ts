import User from '../../models/user.model';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import notificationService from './notification.service';
import { SOCKET_EVENTS } from './notification.constants';
import { corsOrigins } from '../../config/launch';

export interface NotificationSocket extends Socket {
  userId?: string;
  username?: string;
}

interface NotificationRegisterPayload {
  userId: string;
}

interface NotificationReadPayload {
  notificationId: string;
}

let io: Server | null = null;

const initializeSocket = (server: HttpServer): Server => {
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
  });

  io.use(async (socket: NotificationSocket, next) => {
    const token = socket.handshake.auth.token;

    if (!token || typeof token !== 'string') {
      return next(new Error('Authentication error: Token missing'));
    }

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET || '') as string | JwtPayload;
      if (typeof decoded !== 'object' || decoded === null || !('userId' in decoded)) {
        throw new Error('Invalid token payload');
      }
      const user = await User.findById(decoded.userId).select('isBanned').lean();
      if (!user || user.isBanned) throw new Error('Invalid account');
      socket.userId = String(user._id);
      socket.username = typeof decoded.username === 'string' ? decoded.username : undefined;
      next();
    } catch {
      next(new Error('Authentication error: Invalid token'));
    }
  });

  io.on('connection', (socket: Socket & { userId?: string; username?: string }) => {
    void socket.join('user:' + socket.userId);
    console.log(`User connected: ${socket.userId}, Socket ID: ${socket.id}`);

    notificationService.registerUserSocket(socket.userId, socket.id);

    socket.emit(SOCKET_EVENTS.USER_REGISTERED, {
      userId: socket.userId,
      socketId: socket.id,
    });

    socket.on(SOCKET_EVENTS.REGISTER_USER, (data: NotificationRegisterPayload) => {
      if (data.userId === socket.userId) {
        notificationService.registerUserSocket(socket.userId, socket.id);
      }
    });

    socket.on(SOCKET_EVENTS.NOTIFICATION_READ, async (data: NotificationReadPayload) => {
      try {
        await notificationService.markAsRead(data.notificationId, socket.userId);
      } catch (error: unknown) {
        console.error('Error handling notification:read:', error);
        socket.emit('error', {
          message: 'Failed to mark notification as read',
        });
      }
    });

    socket.on('disconnect', (reason: string) => {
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
