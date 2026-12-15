import { describe, expect, it, jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';

jest.mock('../../shared/queues/quoteNotifications.queue', () => ({ enqueueNotificationJob: jest.fn() }));
jest.mock('bcryptjs', () => ({ compare: jest.fn(async () => true), hash: jest.fn(async () => 'new-hash') }));
const userId = '507f1f77bcf86cd799439011';
function setup() {
  const user = { _id: userId, username: 'fixture', email: 'fixture@example.com', password: 'old-hash', credentialVersion: 0, isBanned: false };
  const query = () => ({ select: () => Object.assign(Promise.resolve(user), { lean: async () => user }) });
  const users = {
    findOne: jest.fn(query), findById: jest.fn(query), exists: jest.fn(async () => true),
    updateOne: jest.fn(async (_filter: object, update: { $set: { password: string }; $inc: { credentialVersion: number } }) => {
      user.password = update.$set.password; user.credentialVersion += update.$inc.credentialVersion; return { matchedCount: 1 };
    }),
    findOneAndUpdate: jest.fn(async (_filter: object, update: { $set: { password: string }; $inc: { credentialVersion: number } }, _options?: object) => {
      user.password = update.$set.password; user.credentialVersion += update.$inc.credentialVersion; return user;
    }),
  };
  const config = { get: (key: string) => key === 'REFRESH_SECRET' ? 'refresh-secret' : 'access-secret' };
  const sessions = { start: jest.fn(async () => {}), rotate: jest.fn(async () => true), end: jest.fn(), isAccessActive: jest.fn(async () => true) };
  const auth = new AuthService(users as never, {} as never, new JwtService({ secret: 'access-secret', signOptions: { expiresIn: '15m' } }), config as ConfigService, {} as never, null, sessions as never);
  const strategy = new JwtStrategy(config as ConfigService, users as never, sessions as never);
  return { auth, strategy, users, user, sessions };
}

describe('credential version cutover', () => {
  it('changes password and version together and rejects both old tokens despite stale Redis state', async () => {
    const { auth, strategy, user, users, sessions } = setup();
    const tokens = await auth.login('fixture', 'password');
    expect(jwt.decode(tokens.accessToken)).toMatchObject({ cv: 0 });
    await expect(strategy.authenticateSocket(tokens.accessToken)).resolves.toMatchObject({ userId });
    await auth.updateUserPassword(userId, 'password', 'newpassword', 'newpassword');
    expect(users.updateOne).toHaveBeenCalledWith({ _id: userId, password: 'old-hash' }, { $set: { password: 'new-hash' }, $inc: { credentialVersion: 1 } });
    expect(user.credentialVersion).toBe(1);
    await expect(strategy.authenticateSocket(tokens.accessToken)).rejects.toThrow('revoked');
    await expect(auth.refreshAccessToken(tokens.refreshToken)).rejects.toThrow('revoked');
    expect(sessions.rotate).not.toHaveBeenCalled();
    const current = await auth.login('fixture', 'newpassword');
    expect(jwt.decode(current.refreshToken)).toMatchObject({ cv: 1 });
    await expect(strategy.authenticateSocket(current.accessToken)).resolves.toMatchObject({ userId });
  });

  it('password recovery increments the version atomically and the reset token cannot be reused', async () => {
    const { auth, strategy, user, users } = setup();
    const tokens = await auth.login('fixture', 'password');
    const reset = jwt.sign({ id: userId, email: user.email }, 'access-secret' + user.password);
    await auth.resetPasswordWithToken(userId, reset, 'newpassword', 'newpassword');
    expect(users.findOneAndUpdate).toHaveBeenCalledWith({ _id: userId, email: user.email, password: 'old-hash' }, { $set: { password: 'new-hash' }, $inc: { credentialVersion: 1 } }, { new: true });
    await expect(strategy.authenticateSocket(tokens.accessToken)).rejects.toThrow('revoked');
    await expect(auth.resetPasswordWithToken(userId, reset, 'newpassword', 'newpassword')).rejects.toThrow('invalid or has expired');
  });

  it.each([undefined, -1, 0.5, '0'])('rejects old or malformed credential claims: %p', async cv => {
    const { strategy } = setup();
    const token = jwt.sign({ userId, sid: 'session', cv }, 'access-secret', { expiresIn: '15m' });
    await expect(strategy.authenticateSocket(token)).rejects.toThrow('Invalid access token');
  });

  it('retains password compare-and-set conflict handling', async () => {
    const { auth, users } = setup();
    users.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(auth.updateUserPassword(userId, 'old', 'newpassword', 'newpassword')).rejects.toThrow('Password changed');
    expect(bcrypt.hash).toHaveBeenCalled();
  });
});
