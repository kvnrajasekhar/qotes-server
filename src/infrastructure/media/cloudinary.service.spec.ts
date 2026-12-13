import { describe, expect, it, jest } from '@jest/globals';
import cloudinary from '../../config/cloudinary.config';
import media from './cloudinary.service';

jest.mock('../../config/cloudinary.config', () => ({
  __esModule: true,
  default: { uploader: { upload: jest.fn(), destroy: jest.fn() } },
}));

describe('avatar media provider boundary', () => {
  it('restricts provider decoding to JPEG/PNG and converts invalid images to a client error', async () => {
    jest.mocked(cloudinary.uploader.upload).mockRejectedValueOnce({ http_code: 400, message: 'Invalid image file' } as never);
    await expect(media.uploadImage('temporary-avatar')).rejects.toMatchObject({ status: 400 });
    expect(cloudinary.uploader.upload).toHaveBeenCalledWith('temporary-avatar', expect.objectContaining({ resource_type: 'image', allowed_formats: ['jpg', 'png'] }));
  });

  it('preserves provider outages and configuration errors as server failures', async () => {
    const error = { http_code: 400, message: 'Invalid API key' };
    jest.mocked(cloudinary.uploader.upload).mockRejectedValueOnce(error as never);
    await expect(media.uploadImage('temporary-avatar')).rejects.toEqual(error);
  });

  it('does not silently accept an unconfirmed image deletion', async () => {
    jest.mocked(cloudinary.uploader.destroy).mockResolvedValueOnce({ result: 'not found' } as never);
    await expect(media.deleteImage('missing')).resolves.toBeUndefined();
    jest.mocked(cloudinary.uploader.destroy).mockResolvedValueOnce({ result: 'error' } as never);
    await expect(media.deleteImage('old')).rejects.toThrow('did not confirm');
  });
});
