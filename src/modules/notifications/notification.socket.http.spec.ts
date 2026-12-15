import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { createServer } from 'http';
import { AddressInfo } from 'net';
import { initializeSocket } from './notification.socket';
import notifications from './notification.service';

jest.mock('./notification.service', () => ({
  __esModule: true,
  default: {
    getUserSocketMap: () => new Map(), registerUserSocket: jest.fn(), unregisterUserSocket: jest.fn(),
    emitUnreadCount: jest.fn(async () => {}), markAsRead: jest.fn(async () => {}),
  },
}));
jest.mock('../../config/launch', () => ({ corsOrigins: () => [] }));

function packet(socket: WebSocket, prefix: string) {
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => { cleanup(); reject(new Error('Socket packet timed out: ' + prefix)); }, 5000);
    const receive = (event: MessageEvent) => {
      const data = String(event.data);
      if (data.startsWith(prefix)) { cleanup(); resolve(data); }
    };
    const cleanup = () => { clearTimeout(timeout); socket.removeEventListener('message', receive); };
    socket.addEventListener('message', receive);
  });
}

describe('Socket.IO wire boundary', () => {
  const userId = '507f1f77bcf86cd799439011';
  const server = createServer();
  let io: ReturnType<typeof initializeSocket>;
  beforeAll(async () => {
    io = initializeSocket(server, { authenticateSocket: async () => ({ userId, username: 'fixture' }) } as never,
      { increment: async () => ({ totalHits: 1, timeToExpire: 60 }) });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => { await new Promise<void>(resolve => io.close(() => resolve())); });

  it('rejects null and foreign registrations without crashing, then handles a valid read', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket.io/?EIO=4&transport=websocket`);
    try {
      await packet(socket, '0');
      const connected = packet(socket, '40');
      socket.send('40' + JSON.stringify({ token: 'fixture-token' }));
      await connected;
      for (const payload of [null, { userId: '507f1f77bcf86cd799439012' }]) {
        const rejected = packet(socket, '42["error"');
        socket.send('42' + JSON.stringify(['register:user', payload]));
        expect(await rejected).toContain('Invalid socket request');
      }
      expect(notifications.registerUserSocket).toHaveBeenCalledTimes(1);
      const read = new Promise<void>(resolve => jest.mocked(notifications.markAsRead).mockImplementationOnce(async (id, owner) => {
        expect(id).toBe(userId); expect(owner).toBe(userId); resolve(); return null;
      }));
      socket.send('42' + JSON.stringify(['notification:read', { notificationId: userId }]));
      await read;
      expect(socket.readyState).toBe(WebSocket.OPEN);
    } finally { socket.close(); }
  });
});
