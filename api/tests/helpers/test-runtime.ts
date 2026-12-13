import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { vi } from 'vitest';
import { setDatabase } from '@/config/db.js';
import type { Database } from '@/config/db.js';
import { envSchema, initConfig } from '@/config/env.js';
import type { EnvConfig } from '@/config/env.js';
import { initLogger } from '@/config/logger.js';
import { relations } from '@/database/relations.js';
import { registerMockIngestionCompletionHandler } from '@/infra/ai-service/knowledge/knowledge-mock-client.js';
import { sendPasswordResetCode, sendVerificationCode } from '@/infra/email/email-sender.js';
import type { AuthCodeEmailInput } from '@/infra/email/email-sender.js';
import { resetActionCatalog } from '@/modules/actions/action-catalog.js';
import { resetProviderExecutors } from '@/modules/integrations/provider-registry.js';
import { signAccessToken } from '@/modules/auth/auth.crypto.js';
import { createUser } from '@/modules/auth/auth.repository.js';
import type { UserRecord } from '@/modules/auth/auth.repository.js';
import { clearAuthStores } from '@/modules/auth/auth.stores.js';
import { insertWorkspace } from '@/modules/workspaces/workspaces.repository.js';
import type { WorkspaceRecord } from '@/modules/workspaces/workspaces.repository.js';

const DRIZZLE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

const BASE_TEST_ENV = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  PORT: 3000,
  DATABASE_URL: 'postgres://localhost:5432/felops_test',
  TRUST_PROXY: false,
  CORS_ORIGINS: 'http://localhost:3000',
  JWT_ACCESS_SECRET: 'test-access-secret-minimum-32-chars-long',
  JWT_RESET_SECRET: 'test-reset-secret-minimum-32-chars-long!',
  AUTH_CODE_PEPPER: 'test-code-pepper-minimum-32-chars-long!!',
  REFRESH_TOKEN_PEPPER: 'test-refresh-pepper-min-32-chars-long!!!',
  EMAILJS_SERVICE_ID: 'service_test',
  EMAILJS_PUBLIC_KEY: 'public_test_key',
  EMAILJS_PRIVATE_KEY: 'private_test_key',
  EMAILJS_TEMPLATE_VERIFICATION_ID: 'template_verification',
  EMAILJS_TEMPLATE_RESET_ID: 'template_reset',
  AI_SERVICE_MODE: 'http',
  AI_SERVICE_BASE_URL: 'http://ai-service.test',
  BACKEND_IDENTITY_TOKEN: 'test-backend-identity-token-32-chars-min!',
  AI_IDENTITY_TOKEN: 'test-ai-identity-token-32-chars-minimum!!',
  CLOUDINARY_CLOUD_NAME: 'test-cloud',
  CLOUDINARY_API_KEY: 'test-cloudinary-key',
  CLOUDINARY_API_SECRET: 'test-cloudinary-secret',
} as const;

export interface SentEmail {
  type: 'verification' | 'password_reset';
  to: string;
  code: string;
  expiresInMinutes: number;
}

export interface RecordedEmailSender {
  sent: SentEmail[];
  sendVerificationCode: (input: AuthCodeEmailInput) => Promise<void>;
  sendPasswordResetCode: (input: AuthCodeEmailInput) => Promise<void>;
  clear: () => void;
  latestCodeFor: (input: { email: string; type: 'verification' | 'password_reset' }) => string;
}

export interface TestRuntime {
  emailSender: RecordedEmailSender;
  pglite: PGlite;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

export interface SeededUser {
  user: UserRecord;
  token: string;
}

export interface SeededOwner extends SeededUser {
  workspace: WorkspaceRecord;
}

export function initTestConfig(overrides: Record<string, unknown> = {}): EnvConfig {
  const config = envSchema.parse({
    ...BASE_TEST_ENV,
    ...overrides,
  });
  initConfig(config);
  initLogger(config);
  return config;
}

export async function createTestRuntime(): Promise<TestRuntime> {
  initTestConfig();
  clearAuthStores();
  resetActionCatalog();
  resetProviderExecutors();
  registerMockIngestionCompletionHandler(null);

  const emailSender = createEmailRecorder();
  bindEmailMocks(emailSender);

  const pglite = new PGlite();
  const migrationFolders = readdirSync(DRIZZLE_DIR).sort();
  for (const folder of migrationFolders) {
    const sqlPath = resolve(DRIZZLE_DIR, folder, 'migration.sql');
    await pglite.exec(readFileSync(sqlPath, 'utf8'));
  }

  const { rows: tableRows } = await pglite.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;`,
  );
  if (tableRows.length === 0) {
    throw new Error('No tables found in public schema after applying Drizzle migrations.');
  }
  const tableList = tableRows
    .map((row) => `"public"."${row.tablename.replaceAll('"', '""')}"`)
    .join(', ');
  const truncateSql = `TRUNCATE TABLE ${tableList} RESTART IDENTITY CASCADE;`;

  const db = drizzle({ client: pglite, relations });
  setDatabase(db as unknown as Database);

  return {
    emailSender,
    pglite,
    reset: async () => {
      initTestConfig();
      clearAuthStores();
      resetActionCatalog();
      resetProviderExecutors();
      registerMockIngestionCompletionHandler(null);
      emailSender.clear();
      bindEmailMocks(emailSender);
      await pglite.exec(truncateSql);
    },
    close: async () => {
      registerMockIngestionCompletionHandler(null);
      await pglite.close();
    },
  };
}

export async function seedUser(input: { name?: string; email: string }): Promise<SeededUser> {
  const user = await createUser({
    name: input.name ?? 'Test User',
    email: input.email,
    passwordHash: 'hash',
  });
  const token = await signAccessToken({ userId: user.id, sessionId: `sess-${user.id}` });
  return { user, token };
}

export async function seedOwner(input: {
  name?: string;
  email: string;
  workspaceName?: string;
}): Promise<SeededOwner> {
  const seeded = await seedUser({ name: input.name, email: input.email });
  const workspace = await insertWorkspace({
    ownerId: seeded.user.id,
    name: input.workspaceName ?? 'Acme Studio',
  });
  return { ...seeded, workspace };
}

function createEmailRecorder(): RecordedEmailSender {
  const sent: SentEmail[] = [];
  return {
    sent,
    async sendVerificationCode({ to, code, expiresInMinutes }: AuthCodeEmailInput): Promise<void> {
      sent.push({ type: 'verification', to, code, expiresInMinutes });
    },
    async sendPasswordResetCode({ to, code, expiresInMinutes }: AuthCodeEmailInput): Promise<void> {
      sent.push({ type: 'password_reset', to, code, expiresInMinutes });
    },
    clear(): void {
      sent.length = 0;
    },
    latestCodeFor(input: { email: string; type: 'verification' | 'password_reset' }): string {
      const match = [...sent]
        .reverse()
        .find((item) => item.to === input.email && item.type === input.type && item.code);
      if (!match?.code) {
        throw new Error(`No ${input.type} code sent to ${input.email}`);
      }
      return match.code;
    },
  };
}

function bindEmailMocks(emailSender: RecordedEmailSender): void {
  if (vi.isMockFunction(sendVerificationCode)) {
    vi.mocked(sendVerificationCode)
      .mockReset()
      .mockImplementation((input) => emailSender.sendVerificationCode(input));
  }
  if (vi.isMockFunction(sendPasswordResetCode)) {
    vi.mocked(sendPasswordResetCode)
      .mockReset()
      .mockImplementation((input) => emailSender.sendPasswordResetCode(input));
  }
}
