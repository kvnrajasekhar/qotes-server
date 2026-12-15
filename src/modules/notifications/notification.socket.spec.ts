import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { initializeSocket } from './notification.socket';
import notifications from './notification.service';
import { SOCKET_EVENTS } from './notification.constants';
import { Server } from 'socket.io';

jest.mock('socket.io', () => ({ Server: jest.fn() }));
jest.mock('./notification.service', () => ({
  __esModule: true,
  default: {
    getUserSocketMap: jest.fn(), registerUserSocket: jest.fn(), unregisterUserSocket: jest.fn(),
    emitUnreadCount: jest.fn(), markAsRead: jest.fn(),
  },
}));
jest.mock('../../config/launch', () => ({ corsOrigins: () => [] }));

const userId = '507f1f77bcf86cd799439011';
type Next = (error?: Error) => void;
type SocketMiddleware = (packet: unknown[], next: Next) => void;
type Handler = (...args: unknown[]) => unknown;
let handshake: (socket: unknown, next: Next) => Promise<void>;
let connect: (socket: unknown) => void;
let serverOptions: { maxHttpBufferSize?: number };
let initialized = false;
const auth = { authenticateSocket: jest.fn(async (_token: string) => ({ userId, username: 'fixture' })) };
const limits = { increment: jest.fn(async (_key: string, _ttl: number) => ({ totalHits: 1, timeToExpire: 60 })) };

function socket() {
  const handlers = new Map<string, Handler>();
  let middleware: SocketMiddleware;
  const client = {
    userId, username: 'fixture', id: 'fixture-socket', handshake: { auth: { token: 'fixture-token' } },
    join: jest.fn(async (_room: string) => {}), emit: jest.fn(), disconnect: jest.fn(),
    use: (fn: SocketMiddleware) => { middleware = fn; },
    on: (event: string, fn: Handler) => { handlers.set(event, fn); },
  };
  return { client, handlers, packet: (args: unknown[]) => new Promise<Error | undefined>(resolve => middleware(args, resolve)) };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  limits.increment.mockResolvedValue({ totalHits: 1, timeToExpire: 60 });
  auth.authenticateSocket.mockResolvedValue({ userId, username: 'fixture' });
  jest.mocked(notifications.getUserSocketMap).mockReturnValue(new Map());
  jest.mocked(notifications.emitUnreadCount).mockResolvedValue(undefined);
  jest.mocked(Server).mockImplementation((_server, options) => {
    serverOptions = options;
    return ({
    use: (fn: typeof handshake) => { handshake = fn; },
    on: (_event: string, fn: typeof connect) => { connect = fn; },
    }) as never;
  });
  if (!initialized) {
    initializeSocket({} as never, auth as never, limits);
    initialized = true;
  }
});
afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

describe('notification socket boundary', () => {
  it.each([null, undefined, [], {}, { userId: 'wrong' }, { userId: '507f1f77bcf86cd799439012' }])(
    'rejects invalid registration without invoking data handlers: %j', async payload => {
      const s = socket(); connect(s.client);
      expect(await s.packet([SOCKET_EVENTS.REGISTER_USER, payload])).toBeInstanceOf(Error);
      expect(() => s.handlers.get(SOCKET_EVENTS.REGISTER_USER)(payload)).not.toThrow();
      expect(notifications.registerUserSocket).toHaveBeenCalledTimes(1);
    }
  );

  it('allows authenticated registration and owned read requests; disconnect clears bookkeeping', async () => {
    const s = socket(); connect(s.client);
    expect(await s.packet([SOCKET_EVENTS.REGISTER_USER, { userId }])).toBeUndefined();
    s.handlers.get(SOCKET_EVENTS.REGISTER_USER)({ userId });
    expect(await s.packet([SOCKET_EVENTS.NOTIFICATION_READ, { notificationId: userId }])).toBeUndefined();
    await s.handlers.get(SOCKET_EVENTS.NOTIFICATION_READ)({ notificationId: userId });
    expect(notifications.markAsRead).toHaveBeenCalledWith(userId, userId);
    expect(auth.authenticateSocket).toHaveBeenCalledTimes(2);
    s.handlers.get('disconnect')('test complete');
    expect(notifications.unregisterUserSocket).toHaveBeenCalledWith(userId, s.client.id);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects malformed reads and unknown events before authentication or mutation', async () => {
    const s = socket(); connect(s.client);
    for (const args of [[SOCKET_EVENTS.NOTIFICATION_READ, null], [SOCKET_EVENTS.NOTIFICATION_READ, { notificationId: {} }], ['unknown', {}]]) {
      expect(await s.packet(args)).toBeInstanceOf(Error);
    }
    expect(auth.authenticateSocket).not.toHaveBeenCalled();
    expect(notifications.markAsRead).not.toHaveBeenCalled();
  });

  it('shares the account event limit across sockets and fails closed when Redis is unavailable', async () => {
    const a = socket(), b = socket(); connect(a.client); connect(b.client);
    limits.increment.mockResolvedValueOnce({ totalHits: 30, timeToExpire: 20 });
    expect(await a.packet([SOCKET_EVENTS.REGISTER_USER, { userId }])).toBeUndefined();
    limits.increment.mockResolvedValueOnce({ totalHits: 31, timeToExpire: 20 });
    expect(await b.packet([SOCKET_EVENTS.REGISTER_USER, { userId }])).toBeInstanceOf(Error);
    expect(limits.increment).toHaveBeenLastCalledWith('socket:events:' + userId, 60000);
    expect(b.client.emit).toHaveBeenCalledWith('error', { message: 'Too many socket requests', retryAfter: 20 });
    expect(b.client.disconnect).toHaveBeenCalledWith(true);
    limits.increment.mockRejectedValueOnce(new Error('Redis unavailable'));
    expect(await a.packet([SOCKET_EVENTS.REGISTER_USER, { userId }])).toBeInstanceOf(Error);
  });

  it('rejects revoked sessions before running an event', async () => {
    const s = socket(); connect(s.client);
    auth.authenticateSocket.mockRejectedValueOnce(new Error('revoked'));
    expect(await s.packet([SOCKET_EVENTS.REGISTER_USER, { userId }])).toBeInstanceOf(Error);
    expect(s.client.disconnect).toHaveBeenCalledWith(true);
  });

  it('rechecks idle sessions and disconnects after revocation', async () => {
    const s = socket(); connect(s.client);
    auth.authenticateSocket.mockRejectedValueOnce(new Error('revoked'));
    await jest.advanceTimersByTimeAsync(15000);
    expect(s.client.disconnect).toHaveBeenCalledWith(true);
  });

  it('limits connection attempts and active connections and bounds message size', async () => {
    const s = socket();
    const result = () => new Promise<Error | undefined>(resolve => { void handshake(s.client, resolve); });
    expect(await result()).toBeUndefined();
    expect(limits.increment).toHaveBeenCalledWith('socket:connect:' + userId, 60000);
    limits.increment.mockResolvedValueOnce({ totalHits: 11, timeToExpire: 60 });
    expect(await result()).toBeInstanceOf(Error);
    jest.mocked(notifications.getUserSocketMap).mockReturnValue(new Map([[userId, new Set(['1','2','3','4','5'])]]));
    connect(s.client);
    expect(s.client.disconnect).toHaveBeenCalledWith(true);
    expect(notifications.registerUserSocket).not.toHaveBeenCalled();
    expect(serverOptions.maxHttpBufferSize).toBe(4096);
  });

  it.each(['', 'x'.repeat(4097)])('rejects missing or oversized handshake tokens before authentication', async token => {
    const s = socket(); s.client.handshake.auth.token = token;
    const result = await new Promise<Error | undefined>(resolve => { void handshake(s.client, resolve); });
    expect(result).toBeInstanceOf(Error);
    expect(auth.authenticateSocket).not.toHaveBeenCalled();
    expect(limits.increment).not.toHaveBeenCalled();
  });
});
