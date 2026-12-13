import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { AuthService } from '../auth/auth.service';
import { UsersService } from './users.service';
import { MAX_AVATAR_BYTES, validateAvatar } from '../../infrastructure/media/avatar-upload';

jest.mock('../../infrastructure/cache/cache-invalidation.service', () => ({ CacheInvalidationService: class {} }));
jest.mock('../../shared/utils/redis.utils', () => ({ redis: {}, RedisKeys: {}, CacheTTL: {} }));

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6qkAAAAASUVORK5CYII=', 'base64');
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function setup(content = png) {
  const directory = await mkdtemp(join(tmpdir(), 'qotes-avatar-'));
  directories.push(directory);
  const path = join(directory, 'avatar');
  await writeFile(path, content);
  const file = { path, mimetype: 'image/png' } as Express.Multer.File;
  const order: string[] = [];
  const session = {};
  const users = {
    findOne: () => ({ select: () => ({ lean: async () => ({ avatarUrl: 'old' }) }) }),
    findOneAndUpdate: jest.fn((..._args: unknown[]) => ({ lean: async () => ({ avatarUrl: 'new' }) as { avatarUrl: string } | null })),
    db: { transaction: jest.fn(async (fn: (session: object) => Promise<unknown>) => { const result = await fn(session); order.push('commit'); return result; }) },
  };
  const media = {
    uploadImage: jest.fn(async (..._args: unknown[]) => { order.push('upload'); return 'new'; }),
    getPublicIdFromUrl: (url: string) => url,
    deleteImage: jest.fn(async (url: string) => { order.push('delete:' + url); }),
  };
  const cache = { emitUserUpdated: jest.fn() };
  const service = new UsersService(users as never, {} as never, {} as never, media as never, {} as never, cache as never, {} as never, {} as never);
  return { file, users, media, cache, service, order, session };
}

describe('avatar validation and replacement', () => {
  it('rejects spoofed content and removes the temp file before contacting media storage', async () => {
    const { service, file, media } = await setup(Buffer.from('<svg>not a PNG</svg>'));
    await expect(service.updateUserAvatar('actor', file)).rejects.toThrow('Avatar content');
    expect(media.uploadImage).not.toHaveBeenCalled();
    await expect(readFile(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects oversized content and mismatched MIME types', async () => {
    const { file } = await setup(Buffer.alloc(MAX_AVATAR_BYTES + 1));
    await expect(validateAvatar(file)).rejects.toMatchObject({ status: 413 });
    await writeFile(file.path, png);
    await expect(validateAvatar({ ...file, mimetype: 'image/jpeg' })).rejects.toMatchObject({ status: 400 });
  });

  it('commits the replacement before deleting the old image and cleans the temp file', async () => {
    const { service, file, users, order, session } = await setup();
    await expect(service.updateUserAvatar('actor', file)).resolves.toEqual({ avatarUrl: 'new' });
    expect(order).toEqual(['upload', 'commit', 'delete:old']);
    expect(users.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'actor', isBanned: { $ne: true }, avatarUrl: 'old' },
      { $set: { avatarUrl: 'new' } }, expect.objectContaining({ session, new: true })
    );
    await expect(readFile(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('retains the current avatar when upload fails', async () => {
    const { service, file, media, users } = await setup();
    media.uploadImage.mockRejectedValueOnce(new Error('upload failed'));
    await expect(service.updateUserAvatar('actor', file)).rejects.toThrow('upload failed');
    expect(users.findOneAndUpdate).not.toHaveBeenCalled();
    expect(media.deleteImage).not.toHaveBeenCalled();
    await expect(readFile(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('compensates only the new image if the avatar changed or the account was deleted', async () => {
    const { service, file, users, media, cache } = await setup();
    users.findOneAndUpdate.mockReturnValueOnce({ lean: async () => null });
    await expect(service.updateUserAvatar('actor', file)).rejects.toMatchObject({ status: 409 });
    expect(media.deleteImage).toHaveBeenCalledWith('new');
    expect(media.deleteImage).not.toHaveBeenCalledWith('old');
    expect(cache.emitUserUpdated).not.toHaveBeenCalled();
  });

  it.each([false, true])('handles a failed transaction with unknown commit = %s', async unknown => {
    const { service, file, users, media, cache } = await setup();
    users.db.transaction.mockRejectedValueOnce(Object.assign(new Error('commit failed'), { errorLabels: unknown ? ['UnknownTransactionCommitResult'] : [] }));
    await expect(service.updateUserAvatar('actor', file)).rejects.toThrow('commit failed');
    expect(media.deleteImage.mock.calls).toEqual(unknown ? [] : [['new']]);
    expect(cache.emitUserUpdated).not.toHaveBeenCalled();
  });

  it('returns the committed replacement even when old-image cleanup fails', async () => {
    const { service, file, media, cache } = await setup();
    media.deleteImage.mockRejectedValueOnce(new Error('media unavailable'));
    await expect(service.updateUserAvatar('actor', file)).resolves.toEqual({ avatarUrl: 'new' });
    expect(cache.emitUserUpdated).toHaveBeenCalledWith('actor');
    expect(media.deleteImage).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])('signup compensates uploaded media only for a definite failed commit (unknown = %s)', async unknown => {
    const { file, media } = await setup();
    const User = Object.assign(jest.fn().mockImplementation(() => ({ save: async () => ({}) })), {
      findOne: () => ({ select: () => ({ lean: async () => null }) }),
      db: { transaction: async () => { throw Object.assign(new Error('commit failed'), { errorLabels: unknown ? ['UnknownTransactionCommitResult'] : [] }); } },
    });
    const service = new AuthService(User as never, {} as never, {} as never, {} as never, media as never, {} as never, {} as never);
    await expect(service.saveUser('alice', 'alice@example.com', 'hash', '', '', '', file)).rejects.toMatchObject({ status: 500 });
    expect(media.deleteImage.mock.calls).toEqual(unknown ? [] : [['new']]);
    await expect(readFile(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('signup preserves avatar validation errors and cleans the rejected upload', async () => {
    const { file, media } = await setup(Buffer.from('not an image'));
    const users = { findOne: () => ({ select: () => ({ lean: async () => null }) }) };
    const service = new AuthService(users as never, {} as never, {} as never, {} as never, media as never, {} as never, {} as never);
    await expect(service.saveUser('alice', 'alice@example.com', 'hash', '', '', '', file)).rejects.toMatchObject({ status: 400 });
    expect(media.uploadImage).not.toHaveBeenCalled();
    await expect(readFile(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

});
