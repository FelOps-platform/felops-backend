import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import {
  BadRequestError,
  PayloadTooLargeError,
  UnprocessableEntityError,
} from '../../errors/app-error.js';
import { MAX_KNOWLEDGE_FILE_BYTES } from './knowledge.constants.js';

const uploadSingleFile = multer({
  storage: multer.diskStorage({
    destination: tmpdir(),
    filename: (_req, _file, cb) => {
      cb(null, `felops-knowledge-${randomUUID()}`);
    },
  }),
  limits: {
    fileSize: MAX_KNOWLEDGE_FILE_BYTES,
    files: 1,
    fields: 10,
  },
}).single('file');

export function conditionalKnowledgeUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }

  uploadSingleFile(req, res, (err: unknown) => {
    // Ensure temp disk files are always removed even if downstream validation or request fails.
    const cleanupUploadedTempFile = () => {
      const filePath = req.file?.path;
      if (filePath) {
        void unlink(filePath).catch(() => undefined);
      }
    };
    res.once('finish', cleanupUploadedTempFile);
    res.once('close', cleanupUploadedTempFile);

    if (!err) {
      next();
      return;
    }

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        next(
          new PayloadTooLargeError(
            'Uploaded file exceeds the 10 MB limit',
            'PAYLOAD_TOO_LARGE',
            undefined,
            { cause: err },
          ),
        );
        return;
      }

      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        next(
          new UnprocessableEntityError(
            'Invalid file upload field',
            'VALIDATION_ERROR',
            [{ field: err.field ?? 'file', code: 'invalid_type' }],
            { cause: err },
          ),
        );
        return;
      }

      next(
        new BadRequestError('Malformed multipart request', 'MALFORMED_REQUEST', undefined, {
          cause: err,
        }),
      );
      return;
    }

    next(
      new BadRequestError('Malformed multipart request', 'MALFORMED_REQUEST', undefined, {
        cause: err,
      }),
    );
  });
}
