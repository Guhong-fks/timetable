import { validateImageFile } from '@/lib/security';

describe('validateImageFile', () => {
  it('accepts valid PNG, JPG, JPEG, and WebP images', () => {
    expect(
      validateImageFile({
        name: 'timetable.png',
        type: 'image/png',
        size: 1024 * 500,
        uri: 'file:///storage/emulated/0/DCIM/timetable.png',
      }),
    ).toEqual({ valid: true });

    expect(
      validateImageFile({
        name: 'SCREENSHOT.JPG',
        type: 'image/jpeg',
        size: 2 * 1024 * 1024,
        uri: 'content://media/external/images/media/123',
      }),
    ).toEqual({ valid: true });

    expect(
      validateImageFile({
        name: 'photo.webp',
        type: 'image/webp',
        uri: 'file:///cache/photo.webp',
      }),
    ).toEqual({ valid: true });
  });

  it('rejects unsupported extensions and MIME types', () => {
    expect(validateImageFile({ name: 'doc.pdf', type: 'application/pdf' }).valid).toBe(false);
    expect(validateImageFile({ name: 'evil.png.exe' }).valid).toBe(false);
    expect(validateImageFile({ name: 'a.png', type: 'image/svg+xml' }).valid).toBe(false);
  });

  it('rejects empty files and files exceeding 15 MB', () => {
    expect(validateImageFile({ name: 'a.jpg', size: 0 }).valid).toBe(false);
    expect(validateImageFile({ name: 'huge.png', size: 16 * 1024 * 1024 }).valid).toBe(false);
  });

  it('rejects disallowed URI schemes and non-image data URIs', () => {
    expect(validateImageFile({ name: 'a.png', uri: 'javascript:alert(1)' }).valid).toBe(false);
    expect(validateImageFile({ name: 'a.png', uri: 'http://evil.com/a.png' }).valid).toBe(false);
    expect(validateImageFile({ name: 'a.png', uri: 'data:text/html;base64,abc' }).valid).toBe(false);
    expect(validateImageFile({ name: 'a.png', uri: 'data:image/png;base64,iVBOR' }).valid).toBe(true);
  });
});
