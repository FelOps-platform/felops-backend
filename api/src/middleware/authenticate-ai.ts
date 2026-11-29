import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getConfig } from '../config/env.js';
import { UnauthorizedError } from '../errors/app-error.js';

const BEARER_PREFIX = 'Bearer ';

export function authenticateAi(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.header('authorization');
  if (!authHeader || !authHeader.startsWith(BEARER_PREFIX)) {
    throw new UnauthorizedError('Missing or invalid authorization header', 'UNAUTHENTICATED');
  }

  const token = authHeader.slice(BEARER_PREFIX.length).trim();
  if (!token) {
    throw new UnauthorizedError('Missing bearer token', 'UNAUTHENTICATED');
  }

  const expected = getConfig().AI_IDENTITY_TOKEN;
  if (!isTimingSafeTokenEqual({ provided: token, expected })) {
    throw new UnauthorizedError('Invalid AI identity token', 'UNAUTHENTICATED');
  }

  next();
}

function isTimingSafeTokenEqual(input: { provided: string; expected: string }): boolean {
  // Compare fixed-length SHA-256 digests so timingSafeEqual never throws or leaks token length.
  const providedDigest = createHash('sha256').update(input.provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(input.expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}
