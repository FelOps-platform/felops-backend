import { createReadStream } from 'node:fs';
import { v2 as cloudinary } from 'cloudinary';
import type { EnvConfig } from '../../config/env.js';
import { ServiceUnavailableError } from '../../errors/app-error.js';

export type ObjectStorageConfig = Pick<
  EnvConfig,
  'CLOUDINARY_CLOUD_NAME' | 'CLOUDINARY_API_KEY' | 'CLOUDINARY_API_SECRET'
>;

export type PutObjectInput =
  | {
      key: string;
      body: Buffer;
    }
  | {
      key: string;
      filePath: string;
    };

export interface CreatePresignedDownloadUrlInput {
  key: string;
  expiresInSeconds: number;
}

export interface DeleteObjectInput {
  key: string;
}

const CLOUDINARY_RESOURCE_TYPE = 'raw' as const;
const CLOUDINARY_DELIVERY_TYPE = 'private' as const;
const UPLOAD_TIMEOUT_MS = 30_000;
const DELETE_TIMEOUT_MS = 15_000;

let isInitialized = false;

export function initObjectStorage(config: ObjectStorageConfig): void {
  cloudinary.config({
    cloud_name: config.CLOUDINARY_CLOUD_NAME,
    api_key: config.CLOUDINARY_API_KEY,
    api_secret: config.CLOUDINARY_API_SECRET,
    secure: true,
  });
  isInitialized = true;
}

export async function putObject(input: PutObjectInput): Promise<void> {
  assertObjectStorageInitialized();

  try {
    await uploadRawObject(input);
  } catch (err) {
    throw storageUnavailable('Object storage upload failed', err);
  }
}

export async function createPresignedDownloadUrl(
  input: CreatePresignedDownloadUrlInput,
): Promise<string> {
  assertObjectStorageInitialized();

  if (!Number.isInteger(input.expiresInSeconds) || input.expiresInSeconds <= 0) {
    throw new Error('expiresInSeconds must be a positive integer');
  }

  try {
    const expiresAt = Math.floor(Date.now() / 1000) + input.expiresInSeconds;
    // Cloudinary raw assets embed their file extension inside public_id, so format must stay empty.
    const signedUrl = cloudinary.utils.private_download_url(input.key, '', {
      resource_type: CLOUDINARY_RESOURCE_TYPE,
      type: CLOUDINARY_DELIVERY_TYPE,
      expires_at: expiresAt,
    });
    if (!signedUrl) {
      throw new Error('Cloudinary returned an empty signed download URL');
    }
    return signedUrl;
  } catch (err) {
    throw storageUnavailable('Object storage URL signing failed', err);
  }
}

export async function deleteObject(input: DeleteObjectInput): Promise<void> {
  assertObjectStorageInitialized();

  try {
    const response: unknown = await withTimeout(
      cloudinary.uploader.destroy(input.key, {
        resource_type: CLOUDINARY_RESOURCE_TYPE,
        type: CLOUDINARY_DELIVERY_TYPE,
        invalidate: true,
      }),
      DELETE_TIMEOUT_MS,
      'Cloudinary destroy timed out',
    );
    const result =
      typeof response === 'object' && response !== null && 'result' in response
        ? response.result
        : undefined;
    if (result !== 'ok' && result !== 'not found') {
      throw new Error(`Unexpected Cloudinary destroy result: ${String(result)}`);
    }
  } catch (err) {
    throw storageUnavailable('Object storage delete failed', err);
  }
}

function assertObjectStorageInitialized(): void {
  if (!isInitialized) {
    throw new Error('Object storage not initialized; call initObjectStorage() first.');
  }
}

function uploadRawObject(input: PutObjectInput): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        resource_type: CLOUDINARY_RESOURCE_TYPE,
        type: CLOUDINARY_DELIVERY_TYPE,
        public_id: input.key,
        overwrite: false,
        timeout: UPLOAD_TIMEOUT_MS,
      },
      (error, result) => {
        if (error || !result?.public_id) {
          reject(error ?? new Error('Cloudinary upload returned no public_id'));
          return;
        }
        resolve();
      },
    );

    uploadStream.once('error', reject);

    if ('body' in input) {
      uploadStream.end(input.body);
      return;
    }

    const fileStream = createReadStream(input.filePath);
    fileStream.once('error', (err) => {
      uploadStream.destroy(err);
      reject(err);
    });
    fileStream.pipe(uploadStream);
  });
}

function storageUnavailable(message: string, cause: unknown): ServiceUnavailableError {
  return new ServiceUnavailableError(message, 'UPSTREAM_UNAVAILABLE', [{ service: 'storage' }], {
    cause,
  });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
