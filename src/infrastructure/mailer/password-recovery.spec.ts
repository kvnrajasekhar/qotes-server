import { afterEach, describe, expect, it, jest } from '@jest/globals';
import jwt from 'jsonwebtoken';
import User from '../../models/user.model';
import { forgotPasswordLink } from './forgotPasswordMailer';
import { sendPasswordRecovery } from './password-recovery';

jest.mock('./forgotPasswordMailer', () => ({ forgotPasswordLink: jest.fn(async () => {}) }));
const original = { JWT_SECRET: process.env.JWT_SECRET, LOCALHOST: process.env.LOCALHOST };
afterEach(() => {
  jest.restoreAllMocks();
  for (const key of ['JWT_SECRET', 'LOCALHOST']) {
    if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key];
  }
});

describe('recovery delivery at worker execution', () => {
  it('creates a fresh password-bound 15-minute link at delivery and propagates failure for retry', async () => {
    process.env.JWT_SECRET = 'secret'; process.env.LOCALHOST = 'https://app.example.com/';
    const user = { _id: '507f1f77bcf86cd799439011', email: 'fixture@example.com', password: 'current-hash' };
    const find = jest.spyOn(User, 'findOne').mockReturnValue({ select: async () => user } as never);
    await sendPasswordRecovery(user.email);
    const link = jest.mocked(forgotPasswordLink).mock.calls.slice(-1)[0][1];
    const claims = jwt.verify(link.split('/').slice(-1)[0], 'secretcurrent-hash') as jwt.JwtPayload;
    expect(claims).toMatchObject({ id: user._id, email: user.email });
    expect(claims.exp - claims.iat).toBe(900);
    expect(link).toMatch(/^https:\/\/app.example.com\/forgotpassword\//);
    expect(find).toHaveBeenCalledWith({ email: user.email, isBanned: { $ne: true } });
    jest.mocked(forgotPasswordLink).mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(sendPasswordRecovery(user.email)).rejects.toThrow('provider unavailable');
  });

  it('skips missing accounts without sending mail and rejects malformed jobs', async () => {
    process.env.JWT_SECRET = 'secret'; process.env.LOCALHOST = 'https://app.example.com';
    jest.mocked(forgotPasswordLink).mockClear();
    const find = jest.spyOn(User, 'findOne').mockReturnValue({ select: async () => null } as never);
    await sendPasswordRecovery('missing@example.com');
    expect(forgotPasswordLink).not.toHaveBeenCalled();
    await expect(sendPasswordRecovery('invalid')).rejects.toThrow('Invalid recovery job');
    expect(find).toHaveBeenCalledTimes(1);
  });
});
