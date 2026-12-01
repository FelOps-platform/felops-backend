import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_CODE_TTL_MS,
  AUTH_ERROR_CODES,
  REFRESH_GRACE_WINDOW_MS,
} from '@/modules/auth/auth.constants.js';
import type * as AuthCrypto from '@/modules/auth/auth.crypto.js';
import { findUserByEmail } from '@/modules/auth/auth.repository.js';
import {
  confirmPasswordReset,
  requestPasswordReset,
  verifyPasswordResetCode,
} from '@/modules/auth/services/password-reset.service.js';
import { signUp, verifyEmail } from '@/modules/auth/services/registration.service.js';
import { refresh, signIn } from '@/modules/auth/services/session.service.js';
import { createTestRuntime } from '../helpers/test-runtime.js';
import type { RecordedEmailSender, TestRuntime } from '../helpers/test-runtime.js';

vi.mock('@/infra/email/email-sender.js');
vi.mock('@/modules/auth/auth.crypto.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthCrypto>();
  return {
    ...actual,
    hashPassword: async (password: string) => `mock-hash:${password}`,
    verifyPassword: async (input: { hash: string; password: string }) =>
      input.hash === `mock-hash:${input.password}`,
  };
});

// Covers service-level security, timing, and outage invariants that are impractical to observe over HTTP.
describe('auth service edge cases (PGlite PostgreSQL)', () => {
  let runtime: TestRuntime;
  let emailSender: RecordedEmailSender;

  beforeAll(async () => {
    runtime = await createTestRuntime();
    emailSender = runtime.emailSender;
  });

  afterAll(async () => {
    await runtime.close();
  });

  beforeEach(async () => {
    await runtime.reset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-26T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function createVerifiedAccount(input?: { email?: string; password?: string }) {
    const email = input?.email ?? 'hana@acm.com';
    const password = input?.password ?? 'StrongPassword123!';
    await signUp({ name: 'Hana', email, password });
    const code = emailSender.latestCodeFor({ email, type: 'verification' });
    return verifyEmail({ email, code, password, userAgent: null });
  }

  describe('pre-verification anti-hijacking', () => {
    it('replaces any pre-verification password with the verifier password regardless of sign-up order', async () => {
      await signUp({ name: 'Hana', email: 'hana@acm.com', password: 'AttackerPassword123!' });
      const firstCode = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });

      await signUp({ name: 'Hana', email: 'hana@acm.com', password: 'VictimPassword123!' });
      const secondCode = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });

      await expect(
        verifyEmail({
          email: 'hana@acm.com',
          code: firstCode,
          password: 'VerifierPassword123!',
          userAgent: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: AUTH_ERROR_CODES.INVALID_VERIFICATION_CODE,
      });

      const verified = await verifyEmail({
        email: 'hana@acm.com',
        code: secondCode,
        password: 'VerifierPassword123!',
        userAgent: 'Vitest',
      });
      expect(verified.user.isVerified).toBe(true);

      await expect(
        signIn({ email: 'hana@acm.com', password: 'AttackerPassword123!', userAgent: null }),
      ).rejects.toMatchObject({ statusCode: 401, code: AUTH_ERROR_CODES.INVALID_CREDENTIALS });
      await expect(
        signIn({ email: 'hana@acm.com', password: 'VictimPassword123!', userAgent: null }),
      ).rejects.toMatchObject({ statusCode: 401, code: AUTH_ERROR_CODES.INVALID_CREDENTIALS });

      const signedIn = await signIn({
        email: 'hana@acm.com',
        password: 'VerifierPassword123!',
        userAgent: null,
      });
      expect(signedIn.accessToken).toBeTruthy();

      const saved = await findUserByEmail('hana@acm.com');
      expect(saved?.name).toBe('Hana');
    });

    it('keeps the verifier password even when an attacker signs up after the victim', async () => {
      await signUp({ name: 'Hana', email: 'hana@acm.com', password: 'VictimPassword123!' });
      await signUp({ name: 'Hana', email: 'hana@acm.com', password: 'AttackerPassword123!' });
      const code = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });

      const verified = await verifyEmail({
        email: 'hana@acm.com',
        code,
        password: 'VerifierPassword123!',
        userAgent: null,
      });
      expect(verified.user.isVerified).toBe(true);

      await expect(
        signIn({ email: 'hana@acm.com', password: 'AttackerPassword123!', userAgent: null }),
      ).rejects.toMatchObject({ statusCode: 401, code: AUTH_ERROR_CODES.INVALID_CREDENTIALS });
      await expect(
        signIn({ email: 'hana@acm.com', password: 'VictimPassword123!', userAgent: null }),
      ).rejects.toMatchObject({ statusCode: 401, code: AUTH_ERROR_CODES.INVALID_CREDENTIALS });
    });
  });

  describe('code expiry and attempt lockout', () => {
    it('enforces hash-before-expiry ordering on expired verification codes', async () => {
      await signUp({ name: 'Hana', email: 'hana@acm.com', password: 'StrongPassword123!' });
      const validCode = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });
      const wrongCode = validCode === '000000' ? '111111' : '000000';

      vi.advanceTimersByTime(AUTH_CODE_TTL_MS + 1000);

      await expect(
        verifyEmail({
          email: 'hana@acm.com',
          code: wrongCode,
          password: 'StrongPassword123!',
          userAgent: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: AUTH_ERROR_CODES.INVALID_VERIFICATION_CODE,
      });

      await expect(
        verifyEmail({
          email: 'hana@acm.com',
          code: validCode,
          password: 'StrongPassword123!',
          userAgent: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: AUTH_ERROR_CODES.VERIFICATION_CODE_EXPIRED,
      });
    });

    it('locks out an active verification code after 5 wrong attempts', async () => {
      await signUp({ name: 'Hana', email: 'hana@acm.com', password: 'StrongPassword123!' });
      const validCode = emailSender.latestCodeFor({ email: 'hana@acm.com', type: 'verification' });
      const wrongCode = validCode === '000000' ? '111111' : '000000';

      for (let attempt = 0; attempt < 5; attempt++) {
        await expect(
          verifyEmail({
            email: 'hana@acm.com',
            code: wrongCode,
            password: 'StrongPassword123!',
            userAgent: null,
          }),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: AUTH_ERROR_CODES.INVALID_VERIFICATION_CODE,
        });
      }

      // Even the valid, unexpired code is rejected once max attempts are reached.
      await expect(
        verifyEmail({
          email: 'hana@acm.com',
          code: validCode,
          password: 'StrongPassword123!',
          userAgent: null,
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: AUTH_ERROR_CODES.INVALID_VERIFICATION_CODE,
      });
    });

    it('enforces hash-before-expiry ordering on expired password reset codes', async () => {
      await createVerifiedAccount();
      await requestPasswordReset({ email: 'hana@acm.com' });
      const resetCode = emailSender.latestCodeFor({
        email: 'hana@acm.com',
        type: 'password_reset',
      });
      const wrongCode = resetCode === '000000' ? '111111' : '000000';

      vi.advanceTimersByTime(AUTH_CODE_TTL_MS + 1000);

      await expect(
        verifyPasswordResetCode({ email: 'hana@acm.com', code: wrongCode }),
      ).rejects.toMatchObject({ statusCode: 422, code: AUTH_ERROR_CODES.INVALID_RESET_CODE });

      await expect(
        verifyPasswordResetCode({ email: 'hana@acm.com', code: resetCode }),
      ).rejects.toMatchObject({ statusCode: 422, code: AUTH_ERROR_CODES.RESET_CODE_EXPIRED });
    });
  });

  describe('sessions, token reuse, and email outages', () => {
    it('rotates refresh tokens, honors concurrent grace window, and revokes on stale reuse outside grace', async () => {
      const session1 = await createVerifiedAccount();

      const rotated = await refresh({ rawRefreshToken: session1.refreshToken });
      expect(rotated.refreshToken).not.toBe(session1.refreshToken);

      const concurrent = await refresh({ rawRefreshToken: session1.refreshToken });
      expect(concurrent.refreshToken).toBe(rotated.refreshToken);

      vi.advanceTimersByTime(REFRESH_GRACE_WINDOW_MS + 1000);
      await expect(refresh({ rawRefreshToken: session1.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
        code: AUTH_ERROR_CODES.SESSION_EXPIRED,
      });
      await expect(refresh({ rawRefreshToken: rotated.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
        code: AUTH_ERROR_CODES.SESSION_EXPIRED,
      });
    });

    it('revokes existing sessions on password reset and rejects reset token reuse', async () => {
      const verified = await createVerifiedAccount();

      await requestPasswordReset({ email: 'hana@acm.com' });
      const resetCode = emailSender.latestCodeFor({
        email: 'hana@acm.com',
        type: 'password_reset',
      });
      const { resetToken } = await verifyPasswordResetCode({
        email: 'hana@acm.com',
        code: resetCode,
      });

      await confirmPasswordReset({ resetToken, newPassword: 'BrandNewStrongPassword123!' });

      await expect(
        confirmPasswordReset({ resetToken, newPassword: 'AnotherStrongPassword123!' }),
      ).rejects.toMatchObject({ statusCode: 422, code: AUTH_ERROR_CODES.INVALID_RESET_CODE });

      await expect(refresh({ rawRefreshToken: verified.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
        code: AUTH_ERROR_CODES.SESSION_EXPIRED,
      });
    });

    it('reports email delivery outages as 503 UPSTREAM_UNAVAILABLE', async () => {
      await createVerifiedAccount();
      vi.spyOn(emailSender, 'sendPasswordResetCode').mockRejectedValueOnce(
        new Error('EmailJS outage'),
      );

      await expect(requestPasswordReset({ email: 'hana@acm.com' })).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPSTREAM_UNAVAILABLE',
        details: [{ service: 'email' }],
      });
    });
  });
});
