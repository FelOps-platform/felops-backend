import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initTestConfig } from '../helpers/test-runtime.js';

const { configMock, uploadStreamMock, destroyMock, privateDownloadUrlMock } = vi.hoisted(() => ({
  configMock: vi.fn(),
  uploadStreamMock: vi.fn(),
  destroyMock: vi.fn(),
  privateDownloadUrlMock: vi.fn(),
}));

vi.mock('cloudinary', () => ({
  v2: {
    config: configMock,
    uploader: {
      upload_stream: uploadStreamMock,
      destroy: destroyMock,
    },
    utils: {
      private_download_url: privateDownloadUrlMock,
    },
  },
}));

import {
  createPresignedDownloadUrl,
  deleteObject,
  initObjectStorage,
  putObject,
} from '@/infra/storage/object-storage.js';

describe('object-storage (Cloudinary)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T12:00:00.000Z'));
    initTestConfig();
    initObjectStorage({
      CLOUDINARY_CLOUD_NAME: 'test-cloud',
      CLOUDINARY_API_KEY: 'test-cloudinary-key',
      CLOUDINARY_API_SECRET: 'test-cloudinary-secret',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uploads private raw buffers to Cloudinary', async () => {
    const receivedChunks: Buffer[] = [];
    uploadStreamMock.mockImplementation(
      (
        _options: Record<string, unknown>,
        cb: (err: unknown, result?: { public_id: string }) => void,
      ) => {
        const stream = new PassThrough();
        stream.on('data', (chunk: Buffer) => receivedChunks.push(chunk));
        stream.on('finish', () => cb(null, { public_id: 'workspaces/1/knowledge/doc.pdf' }));
        return stream;
      },
    );

    const payload = Buffer.from('%PDF-1.7 test payload');
    await putObject({
      key: 'workspaces/1/knowledge/doc.pdf',
      body: payload,
    });

    expect(configMock).toHaveBeenCalledTimes(1);
    expect(configMock).toHaveBeenCalledWith({
      cloud_name: 'test-cloud',
      api_key: 'test-cloudinary-key',
      api_secret: 'test-cloudinary-secret',
      secure: true,
    });
    expect(uploadStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_type: 'raw',
        type: 'private',
        public_id: 'workspaces/1/knowledge/doc.pdf',
        overwrite: false,
      }),
      expect.any(Function),
    );
    expect(Buffer.concat(receivedChunks).equals(payload)).toBe(true);
  });

  it('streams private raw files from disk to Cloudinary', async () => {
    const receivedChunks: Buffer[] = [];
    uploadStreamMock.mockImplementation(
      (
        _options: Record<string, unknown>,
        cb: (err: unknown, result?: { public_id: string }) => void,
      ) => {
        const stream = new PassThrough();
        stream.on('data', (chunk: Buffer) => receivedChunks.push(chunk));
        stream.on('finish', () => cb(null, { public_id: 'workspaces/1/knowledge/disk.pdf' }));
        return stream;
      },
    );

    const dir = await mkdtemp(join(tmpdir(), 'felops-storage-'));
    try {
      const filePath = join(dir, 'disk.pdf');
      const payload = Buffer.from('%PDF-1.7 streamed from disk');
      await writeFile(filePath, payload);

      await putObject({
        key: 'workspaces/1/knowledge/disk.pdf',
        filePath,
      });

      expect(Buffer.concat(receivedChunks).equals(payload)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('maps upload callback and stream errors to 503 UPSTREAM_UNAVAILABLE (storage)', async () => {
    uploadStreamMock.mockImplementationOnce(
      (_options: Record<string, unknown>, cb: (err: unknown) => void) => {
        const stream = new PassThrough();
        stream.on('finish', () => cb(new Error('Cloudinary 500')));
        return stream;
      },
    );

    await expect(
      putObject({
        key: 'workspaces/1/knowledge/doc.pdf',
        body: Buffer.from('abc'),
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });

    uploadStreamMock.mockImplementationOnce(() => {
      const stream = new PassThrough();
      queueMicrotask(() => stream.emit('error', new Error('stream broken')));
      return stream;
    });

    await expect(
      putObject({
        key: 'workspaces/1/knowledge/doc.pdf',
        body: Buffer.from('abc'),
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });
  });

  it('creates 30-minute expiring private raw download URLs with empty format', async () => {
    privateDownloadUrlMock.mockReturnValue(
      'https://api.cloudinary.com/v1_1/test-cloud/raw/download?signature=abc',
    );

    const url = await createPresignedDownloadUrl({
      key: 'workspaces/1/knowledge/doc.pdf',
      expiresInSeconds: 1800,
    });

    expect(url).toBe('https://api.cloudinary.com/v1_1/test-cloud/raw/download?signature=abc');
    expect(privateDownloadUrlMock).toHaveBeenCalledWith('workspaces/1/knowledge/doc.pdf', '', {
      resource_type: 'raw',
      type: 'private',
      expires_at: Math.floor(Date.parse('2026-11-28T12:00:00.000Z') / 1000) + 1800,
    });
  });

  it('rejects non-positive expiresInSeconds and maps signing failures to 503 UPSTREAM_UNAVAILABLE', async () => {
    await expect(
      createPresignedDownloadUrl({
        key: 'workspaces/1/knowledge/doc.pdf',
        expiresInSeconds: 0,
      }),
    ).rejects.toThrow(/positive integer/);

    privateDownloadUrlMock.mockImplementation(() => {
      throw new Error('signing error');
    });

    await expect(
      createPresignedDownloadUrl({
        key: 'workspaces/1/knowledge/doc.pdf',
        expiresInSeconds: 1800,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });
  });

  it('deletes private raw objects and treats not found as idempotent success', async () => {
    destroyMock.mockResolvedValueOnce({ result: 'ok' });
    await deleteObject({ key: 'workspaces/1/knowledge/doc.pdf' });

    expect(destroyMock).toHaveBeenCalledWith('workspaces/1/knowledge/doc.pdf', {
      resource_type: 'raw',
      type: 'private',
      invalidate: true,
    });

    destroyMock.mockResolvedValueOnce({ result: 'not found' });
    await expect(deleteObject({ key: 'workspaces/1/knowledge/doc.pdf' })).resolves.toBeUndefined();
  });

  it('maps unexpected or rejected delete outcomes to 503 UPSTREAM_UNAVAILABLE (storage)', async () => {
    destroyMock.mockResolvedValueOnce({ result: 'error' });

    await expect(deleteObject({ key: 'workspaces/1/knowledge/doc.pdf' })).rejects.toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });

    destroyMock.mockRejectedValueOnce(new Error('network reset'));

    await expect(deleteObject({ key: 'workspaces/1/knowledge/doc.pdf' })).rejects.toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });

    destroyMock.mockImplementationOnce(() => new Promise(() => undefined));
    const timedOutDelete = deleteObject({ key: 'workspaces/1/knowledge/doc.pdf' });
    const expectation = expect(timedOutDelete).rejects.toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await expectation;
  });
});
