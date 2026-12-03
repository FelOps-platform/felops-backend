import { describe, expect, it } from 'vitest';
import { envSchema } from '@/config/env.js';

const BASE_ENV = {
  NODE_ENV: 'production',
  LOG_LEVEL: 'info',
  PORT: 3000,
  DATABASE_URL: 'postgres://localhost:5432/felops',
  TRUST_PROXY: '1',
  CORS_ORIGINS: 'https://app.felops.dev',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_RESET_SECRET: 'b'.repeat(32),
  AUTH_CODE_PEPPER: 'c'.repeat(32),
  REFRESH_TOKEN_PEPPER: 'd'.repeat(32),
  EMAILJS_SERVICE_ID: 'service_test',
  EMAILJS_PUBLIC_KEY: 'public_test_key',
  EMAILJS_PRIVATE_KEY: 'private_test_key',
  EMAILJS_TEMPLATE_VERIFICATION_ID: 'template_verification',
  EMAILJS_TEMPLATE_RESET_ID: 'template_reset',
  AI_SERVICE_BASE_URL: 'https://ai.felops.dev/',
  BACKEND_IDENTITY_TOKEN: 'e'.repeat(32),
  AI_IDENTITY_TOKEN: 'f'.repeat(32),
  CLOUDINARY_CLOUD_NAME: 'felops-cloud',
  CLOUDINARY_API_KEY: 'cloudinary-key',
  CLOUDINARY_API_SECRET: 'cloudinary-secret',
} as const;

describe('envSchema', () => {
  it('derives COOKIE_SECURE from NODE_ENV and ignores supplied values', () => {
    expect(envSchema.parse(BASE_ENV).COOKIE_SECURE).toBe(true);
    expect(envSchema.parse({ ...BASE_ENV, NODE_ENV: 'development' }).COOKIE_SECURE).toBe(false);
    expect(envSchema.parse({ ...BASE_ENV, NODE_ENV: 'test' }).COOKIE_SECURE).toBe(false);
    expect(envSchema.parse({ ...BASE_ENV, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(true);
  });

  it('normalizes TRUST_PROXY without allowing blanket true', () => {
    expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY: true }).TRUST_PROXY).toBe(1);
    expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(1);
    expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(envSchema.parse({ ...BASE_ENV, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toBe('loopback');
  });

  it('parses comma-separated CORS_ORIGINS and rejects wildcards', () => {
    expect(
      envSchema.parse({
        ...BASE_ENV,
        CORS_ORIGINS: ' https://app.felops.dev , http://localhost:3000 ',
      }).CORS_ORIGINS,
    ).toEqual(['https://app.felops.dev', 'http://localhost:3000']);

    expect(() => envSchema.parse({ ...BASE_ENV, CORS_ORIGINS: '*' })).toThrow();
    expect(() => envSchema.parse({ ...BASE_ENV, CORS_ORIGINS: '   ' })).toThrow();
  });

  it('normalizes AI_SERVICE_BASE_URL and requires HTTP credentials only when AI_SERVICE_MODE=http', () => {
    expect(envSchema.parse(BASE_ENV).AI_SERVICE_BASE_URL).toBe('https://ai.felops.dev');
    expect(() =>
      envSchema.parse({ ...BASE_ENV, AI_SERVICE_BASE_URL: 'ftp://ai.felops.dev' }),
    ).toThrow();
    expect(() =>
      envSchema.parse({ ...BASE_ENV, AI_SERVICE_BASE_URL: 'https://ai.felops.dev?x=1' }),
    ).toThrow();
    expect(() =>
      envSchema.parse({ ...BASE_ENV, AI_SERVICE_BASE_URL: 'https://ai.felops.dev#frag' }),
    ).toThrow();

    const { AI_SERVICE_BASE_URL: _url, BACKEND_IDENTITY_TOKEN: _tok, ...withoutAiHttp } = BASE_ENV;
    expect(() => envSchema.parse(withoutAiHttp)).toThrow();

    const mockParsed = envSchema.parse({ ...withoutAiHttp, AI_SERVICE_MODE: 'mock' });
    expect(mockParsed.AI_SERVICE_MODE).toBe('mock');
    expect(mockParsed.AI_SERVICE_BASE_URL).toBeUndefined();
    expect(mockParsed.BACKEND_IDENTITY_TOKEN).toBeUndefined();
  });
});
