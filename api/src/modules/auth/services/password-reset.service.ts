import { getDb } from '../../../config/db.js';
import { NotFoundError, UnprocessableEntityError } from '../../../errors/app-error.js';
import { sendPasswordResetCode } from '../../../infra/email/email-sender.js';
import {
  AUTH_CODE_MAX_ATTEMPTS,
  AUTH_CODE_PURPOSE,
  AUTH_CODE_TTL_MINUTES,
  AUTH_ERROR_CODES,
  USER_RESOURCE_NAME,
} from '../auth.constants.js';
import { hashPassword, signResetToken, verifyResetToken } from '../auth.crypto.js';
import {
  consumeAuthCode,
  findAuthCodeById,
  findUserByEmail,
  revokeAllUserSessions,
  updateUserPasswordAndVerify,
} from '../auth.repository.js';
import type { AuthCodeRecord } from '../auth.repository.js';
import { issueAuthCode, sendAuthEmail, verifyActiveAuthCode } from './auth-code.helper.js';

export async function requestPasswordReset(input: { email: string }): Promise<void> {
  const now = new Date();

  const user = await findUserByEmail(input.email);
  if (!user) {
    throw new NotFoundError('User not found', 'NOT_FOUND', [{ resource: USER_RESOURCE_NAME }]);
  }

  const code = await getDb().transaction((tx) =>
    issueAuthCode(
      {
        userId: user.id,
        purpose: AUTH_CODE_PURPOSE.PASSWORD_RESET,
        now,
        shouldInvalidatePrior: true,
      },
      tx,
    ),
  );

  await sendAuthEmail('password_reset', () =>
    sendPasswordResetCode({
      to: input.email,
      code,
      expiresInMinutes: AUTH_CODE_TTL_MINUTES,
    }),
  );
}

export async function verifyPasswordResetCode(input: {
  email: string;
  code: string;
}): Promise<{ resetToken: string }> {
  const now = new Date();

  const txResult = await getDb().transaction(async (tx) => {
    const user = await findUserByEmail(input.email, tx);
    if (!user) {
      return { isValid: false as const, reason: 'invalid' as const };
    }

    const check = await verifyActiveAuthCode(
      { userId: user.id, purpose: AUTH_CODE_PURPOSE.PASSWORD_RESET, code: input.code, now },
      tx,
    );
    if (!check.isValid) {
      return check;
    }

    return { isValid: true as const, userId: user.id, authCodeId: check.authCode.id };
  });

  if (!txResult.isValid) {
    const errorCode =
      txResult.reason === 'expired'
        ? AUTH_ERROR_CODES.RESET_CODE_EXPIRED
        : AUTH_ERROR_CODES.INVALID_RESET_CODE;
    throw new UnprocessableEntityError('Password reset code check failed', errorCode);
  }

  const resetToken = await signResetToken({
    userId: txResult.userId,
    authCodeId: txResult.authCodeId,
  });
  return { resetToken };
}

export async function confirmPasswordReset(input: {
  resetToken: string;
  newPassword: string;
}): Promise<void> {
  const payload = await verifyResetTokenOrThrow(input.resetToken);
  const now = new Date();
  const authCode = requireUsableResetAuthCode({
    authCode: await findAuthCodeById(payload.authCodeId),
    userId: payload.userId,
    now,
  });

  // Hash password outside the DB transaction to avoid holding a connection during Argon2id.
  const passwordHash = await hashPassword(input.newPassword);

  await getDb().transaction(async (tx) => {
    const isConsumed = await consumeAuthCode({ authCodeId: authCode.id, now }, tx);
    if (!isConsumed) {
      throw new UnprocessableEntityError(
        'Invalid password reset code',
        AUTH_ERROR_CODES.INVALID_RESET_CODE,
      );
    }

    await updateUserPasswordAndVerify({ userId: payload.userId, passwordHash }, tx);
    await revokeAllUserSessions({ userId: payload.userId, revokedAt: now }, tx);
  });
}

async function verifyResetTokenOrThrow(
  resetToken: string,
): Promise<{ userId: number; authCodeId: number }> {
  try {
    return await verifyResetToken(resetToken);
  } catch (err) {
    if (err instanceof Error && err.name === 'JWTExpired') {
      throw new UnprocessableEntityError(
        'Password reset token expired',
        AUTH_ERROR_CODES.RESET_CODE_EXPIRED,
        undefined,
        { cause: err },
      );
    }
    throw new UnprocessableEntityError(
      'Invalid password reset token',
      AUTH_ERROR_CODES.INVALID_RESET_CODE,
      undefined,
      { cause: err },
    );
  }
}

function requireUsableResetAuthCode(input: {
  authCode: AuthCodeRecord | null;
  userId: number;
  now: Date;
}): AuthCodeRecord {
  const { authCode, userId, now } = input;
  if (
    !authCode ||
    authCode.userId !== userId ||
    authCode.purpose !== AUTH_CODE_PURPOSE.PASSWORD_RESET ||
    authCode.consumedAt !== null ||
    authCode.attempts >= AUTH_CODE_MAX_ATTEMPTS
  ) {
    throw new UnprocessableEntityError(
      'Invalid password reset code',
      AUTH_ERROR_CODES.INVALID_RESET_CODE,
    );
  }

  if (authCode.expiresAt.getTime() <= now.getTime()) {
    throw new UnprocessableEntityError(
      'Password reset code expired',
      AUTH_ERROR_CODES.RESET_CODE_EXPIRED,
    );
  }

  return authCode;
}
