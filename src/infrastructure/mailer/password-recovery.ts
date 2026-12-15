import jwt from 'jsonwebtoken';
import { isEmail } from 'class-validator';
import User from '../../models/user.model';
import { forgotPasswordLink } from './forgotPasswordMailer';

export function passwordRecoveryOrigin() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required for password recovery');
  const host =
    process.env.LOCALHOST ||
    process.env.RENDER_EXTERNAL_URL ||
    (process.env.RENDER_EXTERNAL_HOSTNAME
      ? `https://${process.env.RENDER_EXTERNAL_HOSTNAME}`
      : 'http://localhost:3030');
  const url = new URL(host);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['http:', 'https:'].includes(url.protocol) ||
    (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')
  ) {
    throw new Error('Password recovery requires a valid web host; use HTTPS in production');
  }
  return url.href.replace(/\/$/, '');
}

export async function sendPasswordRecovery(email: string) {
  if (typeof email !== 'string' || !isEmail(email)) throw new Error('Invalid recovery job');
  const origin = passwordRecoveryOrigin();
  const user = await User.findOne({ email, isBanned: { $ne: true } }).select('+password');
  if (!user) return;
  const token = jwt.sign(
    { email: user.email, id: String(user._id) },
    process.env.JWT_SECRET + user.password,
    { expiresIn: '15m' }
  );
  await forgotPasswordLink(user.email, `${origin}/forgotpassword/${user._id}/${token}`);
}
