import type { Response } from 'express';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError, UnauthorizedError } from '@/errors/app-error.js';
import { extractPgCode, normalizeError } from '@/errors/error-normalizer.js';
import { getAuthUser } from '@/middleware/authenticate.js';
import { getValidated } from '@/middleware/validate.js';

describe('error normalizer', () => {
  it('passes existing AppError through unchanged', () => {
    const err = new UnauthorizedError('Bad creds', 'INVALID_CREDENTIALS');
    expect(normalizeError(err)).toBe(err);
  });

  it('normalizes ZodError to 422 VALIDATION_ERROR with field details', () => {
    const schema = z.object({ email: z.email() });
    const result = schema.safeParse({ email: 'not-an-email' });
    expect(result.success).toBe(false);
    if (result.success) return;

    const normalized = normalizeError(result.error);
    expect(normalized.statusCode).toBe(422);
    expect(normalized.code).toBe('VALIDATION_ERROR');
    expect(normalized.details).toEqual([{ field: 'email', code: 'invalid_format' }]);
  });

  it('normalizes malformed JSON SyntaxError and payload too large', () => {
    const parseErr = Object.assign(new SyntaxError('Unexpected token'), {
      type: 'entity.parse.failed',
    });
    expect(normalizeError(parseErr)).toMatchObject({
      statusCode: 400,
      code: 'MALFORMED_REQUEST',
    });

    const tooLarge = { type: 'entity.too.large' };
    expect(normalizeError(tooLarge)).toMatchObject({
      statusCode: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('normalizes JWT errors to 401 UNAUTHENTICATED', () => {
    const jwtErr = new Error('token expired');
    jwtErr.name = 'JWTExpired';
    expect(normalizeError(jwtErr)).toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
    });
  });

  it('normalizes PostgreSQL SQLSTATE errors', () => {
    expect(extractPgCode({ cause: { code: '23505' } })).toBe('23505');
    expect(extractPgCode(new Error('plain'))).toBeUndefined();
    expect(normalizeError({ code: '23505' })).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
    expect(normalizeError({ code: '23503' })).toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(normalizeError({ cause: { code: '22P02' } })).toMatchObject({
      statusCode: 422,
      code: 'VALIDATION_ERROR',
    });
    expect(normalizeError({ code: '40001' })).toMatchObject({
      statusCode: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      details: [{ service: 'storage' }],
    });
  });

  it('normalizes unknown errors to non-operational 500 INTERNAL_ERROR', () => {
    const normalized = normalizeError(new Error('secret db string'));
    expect(normalized).toBeInstanceOf(AppError);
    expect(normalized.statusCode).toBe(500);
    expect(normalized.code).toBe('INTERNAL_ERROR');
    expect(normalized.isOperational).toBe(false);
  });
});

describe('middleware context guards', () => {
  it('fails fast when getAuthUser or getValidated is called without middleware', () => {
    const emptyRes = { locals: {} } as unknown as Response;
    expect(() => getAuthUser(emptyRes)).toThrow(/authenticate middleware/);
    expect(() => getValidated(emptyRes)).toThrow(/validate\(\) middleware/);
  });
});
