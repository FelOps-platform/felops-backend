import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '@/app.js';
import { authenticate } from '@/middleware/authenticate.js';
import { AUTH_ERROR_CODES, REFRESH_COOKIE_NAME } from '@/modules/auth/auth.constants.js';
import type * as AuthCrypto from '@/modules/auth/auth.crypto.js';
import { authRouter } from '@/modules/auth/auth.routes.js';
import { createTestRuntime, initTestConfig } from '../helpers/test-runtime.js';
import type { RecordedEmailSender, TestRuntime } from '../helpers/test-runtime.js';

vi.mock('@/infra/email/email-sender.js');
// Limiter counters are module-level and not reset by runtime.reset(); the real wrapper is tested in app.test.ts.
vi.mock('@/middleware/rate-limit.js', () => ({
  createRateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('@/modules/auth/auth.crypto.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthCrypto>();
  return {
    ...actual,
    hashPassword: async (password: string) => `mock-hash:${password}`,
    verifyPassword: async (input: { hash: string; password: string }) =>
      input.hash === `mock-hash:${input.password}`,
  };
});

function getSetCookies(header: string[] | string | undefined): string[] {
  return Array.isArray(header) ? header : header ? [header] : [];
}

function findRefreshSetCookie(header: string[] | string | undefined): string {
  const match = getSetCookies(header).find((cookie) =>
    cookie.startsWith(`${REFRESH_COOKIE_NAME}=`),
  );
  if (!match) {
    throw new Error('Refresh cookie not set');
  }
  return match;
}

function extractCookieHeader(header: string[] | string | undefined): string {
  return findRefreshSetCookie(header).split(';')[0];
}

describe('Auth HTTP integration (/api/v1/auth)', () => {
  let runtime: TestRuntime;
  let emailSender: RecordedEmailSender;
  let app: express.Express;

  beforeAll(async () => {
    runtime = await createTestRuntime();
    emailSender = runtime.emailSender;

    const router = express.Router();
    router.use('/auth', authRouter);
    router.get('/protected', authenticate, (_req, res) => {
      res.status(200).json({ data: res.locals.auth });
    });
    app = createApp(router);
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    await runtime.reset();
  });

  async function signUpAndVerify(input?: { name?: string; email?: string; password?: string }) {
    const name = input?.name ?? 'Hana Ehab';
    const email = input?.email ?? 'hana@acm.com';
    const password = input?.password ?? 'StrongPassword123!';

    const signUpRes = await request(app).post('/api/v1/auth/sign-up').send({
      name,
      email,
      password,
    });
    expect(signUpRes.status).toBe(202);

    const code = emailSender.latestCodeFor({
      email: email.trim().toLowerCase(),
      type: 'verification',
    });
    const verifyRes = await request(app).post('/api/v1/auth/verify-email').send({
      email: email.trim().toLowerCase(),
      code,
      password,
    });
    expect(verifyRes.status).toBe(200);

    return {
      accessToken: verifyRes.body.data.accessToken as string,
      user: verifyRes.body.data.user as {
        id: number;
        name: string;
        email: string;
        isVerified: boolean;
      },
      cookie: extractCookieHeader(verifyRes.headers['set-cookie']),
      setCookie: findRefreshSetCookie(verifyRes.headers['set-cookie']),
    };
  }

  describe('sign-up and email verification', () => {
    it('rejects weak passwords on sign-up with 422 VALIDATION_ERROR', async () => {
      const res = await request(app).post('/api/v1/auth/sign-up').send({
        name: 'Hana Ehab',
        email: 'hana@acm.com',
        password: 'short',
      });

      expect(res.status).toBe(422);
      expect(res.body).toEqual({
        error: {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'password', code: 'too_small' }],
        },
      });
    });

    it('normalizes input on sign-up, verifies email, omits passwordHash, and sets HttpOnly cookie', async () => {
      const signUpRes = await request(app).post('/api/v1/auth/sign-up').send({
        name: '  Hana Ehab  ',
        email: '  Hana@ACM.com  ',
        password: 'StrongPassword123!',
      });
      expect(signUpRes.status).toBe(202);
      expect(signUpRes.text).toBe('');

      const code = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });
      const verifyRes = await request(app).post('/api/v1/auth/verify-email').send({
        email: 'hana@acm.com',
        code,
        password: 'StrongPassword123!',
      });

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.accessToken).toBeTruthy();
      expect(verifyRes.body.data.user).toMatchObject({
        name: 'Hana Ehab',
        email: 'hana@acm.com',
        isVerified: true,
      });
      expect(verifyRes.body.data.user.passwordHash).toBeUndefined();

      const setCookie = findRefreshSetCookie(verifyRes.headers['set-cookie']);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain('Path=/api/v1/auth');
      expect(setCookie).toContain('Max-Age=');
      expect(setCookie).not.toContain('Secure');
    });

    it('sets Secure and SameSite=None refresh cookies when NODE_ENV=production', async () => {
      initTestConfig({ NODE_ENV: 'production' });

      const { setCookie } = await signUpAndVerify();

      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=None');
      expect(setCookie).toContain('Path=/api/v1/auth');
    });

    it('returns 409 EMAIL_ALREADY_EXISTS when signing up with an already-verified email', async () => {
      await signUpAndVerify();

      const duplicate = await request(app).post('/api/v1/auth/sign-up').send({
        name: 'Hana Ehab',
        email: 'hana@acm.com',
        password: 'StrongPassword123!',
      });

      expect(duplicate.status).toBe(409);
      expect(duplicate.body).toEqual({
        error: { code: AUTH_ERROR_CODES.EMAIL_ALREADY_EXISTS },
      });
    });
  });

  describe('resend verification', () => {
    it('sends a fresh verification code and invalidates the prior code', async () => {
      const signUpRes = await request(app).post('/api/v1/auth/sign-up').send({
        name: 'Hana',
        email: 'hana@acm.com',
        password: 'StrongPassword123!',
      });
      expect(signUpRes.status).toBe(202);
      const firstCode = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });

      const resendRes = await request(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: '  Hana@ACM.com  ' });
      expect(resendRes.status).toBe(202);
      expect(resendRes.text).toBe('');

      const resentCode = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });

      const staleVerify = await request(app).post('/api/v1/auth/verify-email').send({
        email: 'hana@acm.com',
        code: firstCode,
        password: 'StrongPassword123!',
      });
      expect(staleVerify.status).toBe(422);
      expect(staleVerify.body).toEqual({
        error: { code: AUTH_ERROR_CODES.INVALID_VERIFICATION_CODE },
      });

      const freshVerify = await request(app).post('/api/v1/auth/verify-email').send({
        email: 'hana@acm.com',
        code: resentCode,
        password: 'StrongPassword123!',
      });
      expect(freshVerify.status).toBe(200);
      expect(freshVerify.body.data.user.isVerified).toBe(true);
    });

    it('returns 404 for unknown emails and 409 for already-verified accounts', async () => {
      const missingRes = await request(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'missing@acm.com' });
      expect(missingRes.status).toBe(404);
      expect(missingRes.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'user' }] },
      });

      await signUpAndVerify();

      const verifiedRes = await request(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'hana@acm.com' });
      expect(verifiedRes.status).toBe(409);
      expect(verifiedRes.body).toEqual({
        error: { code: AUTH_ERROR_CODES.EMAIL_ALREADY_VERIFIED },
      });
    });
  });

  describe('sign-in, /auth/me, and protected routes', () => {
    it('returns 401 on wrong credentials or unknown email and 403 when unverified', async () => {
      const signUpRes = await request(app).post('/api/v1/auth/sign-up').send({
        name: 'Hana',
        email: 'hana@acm.com',
        password: 'StrongPassword123!',
      });
      expect(signUpRes.status).toBe(202);

      const wrongPassword = await request(app).post('/api/v1/auth/sign-in').send({
        email: 'hana@acm.com',
        password: 'WrongPassword123!',
      });
      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.body).toEqual({
        error: { code: AUTH_ERROR_CODES.INVALID_CREDENTIALS },
      });

      const unknownEmail = await request(app).post('/api/v1/auth/sign-in').send({
        email: 'missing@acm.com',
        password: 'WrongPassword123!',
      });
      expect(unknownEmail.status).toBe(401);
      expect(unknownEmail.body).toEqual({
        error: { code: AUTH_ERROR_CODES.INVALID_CREDENTIALS },
      });

      const unverified = await request(app).post('/api/v1/auth/sign-in').send({
        email: 'hana@acm.com',
        password: 'StrongPassword123!',
      });
      expect(unverified.status).toBe(403);
      expect(unverified.body).toEqual({
        error: { code: AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED },
      });
    });

    it('rejects unauthenticated requests to /auth/me and protected routes with 401', async () => {
      const unauthMe = await request(app).get('/api/v1/auth/me');
      expect(unauthMe.status).toBe(401);
      expect(unauthMe.body).toEqual({ error: { code: AUTH_ERROR_CODES.UNAUTHENTICATED } });

      const unauthProtected = await request(app).get('/api/v1/protected');
      expect(unauthProtected.status).toBe(401);
      expect(unauthProtected.body).toEqual({ error: { code: AUTH_ERROR_CODES.UNAUTHENTICATED } });
    });

    it('grants access to /auth/me and protected routes with a valid bearer token', async () => {
      const session = await signUpAndVerify();

      const meRes = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${session.accessToken}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data).toMatchObject({
        id: session.user.id,
        email: 'hana@acm.com',
        isVerified: true,
      });

      const protectedRes = await request(app)
        .get('/api/v1/protected')
        .set('Authorization', `Bearer ${session.accessToken}`);
      expect(protectedRes.status).toBe(200);
      expect(protectedRes.body.data.userId).toBe(session.user.id);
    });
  });

  describe('refresh rotation, sign-out, and origin checks', () => {
    it('rotates refresh cookies, revokes and clears cookie on sign-out, and keeps sign-out idempotent', async () => {
      const session = await signUpAndVerify();

      const refreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', session.cookie);
      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.data.accessToken).toBeTruthy();
      const rotatedCookie = extractCookieHeader(refreshRes.headers['set-cookie']);
      expect(rotatedCookie).not.toBe(session.cookie);

      const signOutRes = await request(app)
        .post('/api/v1/auth/sign-out')
        .set('Cookie', rotatedCookie);
      expect(signOutRes.status).toBe(204);
      const clearedCookie = findRefreshSetCookie(signOutRes.headers['set-cookie']);
      expect(clearedCookie).toContain(`${REFRESH_COOKIE_NAME}=;`);
      expect(clearedCookie).toContain('Path=/api/v1/auth');

      const afterSignOut = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', rotatedCookie);
      expect(afterSignOut.status).toBe(401);
      expect(afterSignOut.body).toEqual({ error: { code: AUTH_ERROR_CODES.SESSION_EXPIRED } });

      const idempotentSignOut = await request(app).post('/api/v1/auth/sign-out');
      expect(idempotentSignOut.status).toBe(204);
    });

    it('rejects cookie-authenticated requests from disallowed origins with 403 and permits configured origins', async () => {
      const blockedRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'https://evil.example');
      expect(blockedRefresh.status).toBe(403);
      expect(blockedRefresh.body).toEqual({ error: { code: 'FORBIDDEN' } });

      const blockedSignOut = await request(app)
        .post('/api/v1/auth/sign-out')
        .set('Origin', 'https://evil.example');
      expect(blockedSignOut.status).toBe(403);
      expect(blockedSignOut.body).toEqual({ error: { code: 'FORBIDDEN' } });

      const allowed = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:3000');
      expect(allowed.status).toBe(401);
      expect(allowed.body).toEqual({ error: { code: AUTH_ERROR_CODES.SESSION_EXPIRED } });
    });
  });

  describe('2-step password reset', () => {
    it('returns 404 NOT_FOUND when requesting reset for an unknown email', async () => {
      const res = await request(app)
        .post('/api/v1/auth/password-reset/request')
        .send({ email: 'missing@acm.com' });

      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { code: 'NOT_FOUND', details: [{ resource: 'user' }] },
      });
    });

    it('completes request -> verify -> confirm and allows sign-in with the new password', async () => {
      const signUpRes = await request(app).post('/api/v1/auth/sign-up').send({
        name: 'Hana',
        email: 'hana@acm.com',
        password: 'StrongPassword123!',
      });
      expect(signUpRes.status).toBe(202);

      const reqRes = await request(app)
        .post('/api/v1/auth/password-reset/request')
        .send({ email: 'hana@acm.com' });
      expect(reqRes.status).toBe(202);

      const resetCode = emailSender.latestCodeFor({
        email: 'hana@acm.com',
        type: 'password_reset',
      });

      const verifyReset = await request(app)
        .post('/api/v1/auth/password-reset/verify')
        .send({ email: 'hana@acm.com', code: resetCode });
      expect(verifyReset.status).toBe(200);
      const { resetToken } = verifyReset.body.data as { resetToken: string };
      expect(resetToken).toBeTruthy();

      const confirmRes = await request(app)
        .post('/api/v1/auth/password-reset/confirm')
        .send({ resetToken, newPassword: 'NewStrongPassword123!' });
      expect(confirmRes.status).toBe(204);

      const signInRes = await request(app).post('/api/v1/auth/sign-in').send({
        email: 'hana@acm.com',
        password: 'NewStrongPassword123!',
      });
      expect(signInRes.status).toBe(200);
      expect(signInRes.body.data.user.isVerified).toBe(true);
    });
  });
});
