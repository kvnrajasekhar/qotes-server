import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { forgotPasswordLink } from './forgotPasswordMailer';

afterEach(() => jest.restoreAllMocks());
describe('recovery provider logging', () => {
  it('does not copy provider response bodies or reset links into errors and logs', async () => {
    const key = process.env.BREVO_API_KEY;
    process.env.BREVO_API_KEY = 'synthetic-key';
    try {
      const link = 'https://app.example.com/forgotpassword/user/private-token';
      const error = jest.spyOn(console, 'error').mockImplementation(() => {});
      const body = jest.fn(async () => link);
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 400, text: body } as never);
      await expect(forgotPasswordLink('fixture@example.com', link)).rejects.toThrow('Password recovery delivery failed (400)');
      expect(body).not.toHaveBeenCalled();
      expect(JSON.stringify(error.mock.calls)).not.toContain('private-token');
      expect(JSON.stringify(error.mock.calls)).not.toContain('synthetic-key');
    } finally {
      if (key === undefined) delete process.env.BREVO_API_KEY; else process.env.BREVO_API_KEY = key;
    }
  });
});
