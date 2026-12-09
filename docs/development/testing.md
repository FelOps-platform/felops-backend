# Backend testing strategy

This page explains how the Backend test suite is organized, what is real, what is mocked, and how to add tests.

## Commands

Run from the repository root:

```bash
npm run lint --prefix api
npm run typecheck --prefix api
npm test --prefix api
npm run build --prefix api
npm run openapi:check --prefix api
bash bin/check-backend-docs.sh
bash bin/check-agent-workflow.sh
```

`npm test --prefix api` sets `NODE_ENV=test` and runs Vitest once. Tests do not need Infisical credentials, a live PostgreSQL server, or EmailJS access.

## Test stack

- **Vitest 5** for the runner, mocks, fake timers, and assertions (`restoreMocks: true` and `unstubGlobals: true` enabled globally in `api/vitest.config.ts`).
- **Supertest** for HTTP integration through the real Express app.
- **`@electric-sql/pglite`** for an in-memory PostgreSQL database.
- **Real Drizzle migrations** from `api/drizzle/` applied in order.

The tests execute real SQL, constraints, indexes, and transactions, including runtime cascade and `SET NULL` deletes (for example, agent hard-delete in `agents.test.ts`). Migrations run against an empty PGlite database, so populated-table migration paths are not covered. There are no `InMemory*Repository` fakes.

## Test runtime

`createTestRuntime()` in `api/tests/helpers/test-runtime.ts`:

1. Parses a known `NODE_ENV=test` config via `initTestConfig(overrides?)` and calls `initConfig()` + `initLogger()`.
2. Clears the in-memory refresh grace store and resets the action catalog.
3. Creates a fresh PGlite database and executes every `api/drizzle/<migration>/migration.sql` in sorted order.
4. Queries `pg_tables` in `public` so `reset()` truncates every public table cleanly without relying on a single root FK cascade.
5. Creates Drizzle with the real relations and injects it via `setDatabase()`.
6. Returns helpers:
   - `runtime.reset()` — restores default test config (`initTestConfig()`), clears auth stores, resets the action catalog, clears and rebinds the email recorder, and runs `TRUNCATE TABLE ... RESTART IDENTITY CASCADE` across all `public` tables.
   - `runtime.close()` — closes PGlite.
   - `runtime.emailSender` — records verification/reset emails instead of sending them.

`test-runtime.ts` also exports lightweight shared seeders (`seedUser`, `seedOwner`) for authenticated user + workspace setup without repeating boilerplate across integration files.

Typical lifecycle:

```ts
beforeAll(async () => {
  runtime = await createTestRuntime();
});
beforeEach(async () => {
  await runtime.reset();
});
afterAll(async () => {
  await runtime.close();
});
```

## What is mocked

Only slow or external boundaries are mocked:

| Boundary                                   | Where                       | Why                                                              |
| ------------------------------------------ | --------------------------- | ---------------------------------------------------------------- |
| EmailJS (`email-sender`)                    | Auth service and HTTP tests | No network, no real inbox                                        |
| Argon2 (`hashPassword` / `verifyPassword`) | Auth service and HTTP tests | Keep tests fast                                                  |
| Rate limiter                               | Auth HTTP test only         | Its counters are module-level and not reset by `runtime.reset()` |

Everything else is real: JWT signing, HMAC codes and refresh secrets, refresh rotation, transactions, SQL, constraints, and the error pipeline.

The real Argon2id implementation is still covered by `api/tests/unit/auth.crypto.test.ts`; Jest/Vitest timing is why that test has a longer timeout.

Email delivery details and EmailJS setup are in [Email delivery](email.md).

The rate-limit wrapper itself is covered by `api/tests/integration/app.test.ts`. The auth HTTP test mocks it so accumulated counters do not make later requests flaky.

## Coverage map

| File                                   | Layer           | What it protects                                                                                                               |
| -------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `tests/integration/app.test.ts`        | HTTP foundation | Health, request IDs, 404, malformed JSON, 500 envelope, payload limit, rate-limit wrapper                                      |
| `tests/integration/auth.test.ts`       | HTTP auth       | Sign-up, verify, resend, sign-in, `/auth/me`, refresh rotation, sign-out + cookie clearing, password reset, prod cookies, Origin guard |
| `tests/integration/workspaces.test.ts` | HTTP workspaces | Auth requirement, validation, create/list/get, owner isolation, 10-workspace cap                                               |
| `tests/integration/agents.test.ts`     | HTTP agents     | Auth/owner isolation, validation, CRUD, pagination/search, hard-delete cascades, action & knowledge assignments, live availability |
| `tests/unit/auth.service.test.ts`      | Auth services   | Service-only security/timing/outage edge cases: pre-hijack overwrite, expiry ordering, active-code lockout, refresh grace, token reuse, email outage |
| `tests/unit/auth.crypto.test.ts`       | Crypto          | Argon2id, HMAC codes/secrets, refresh token parsing, JWT separation                                                            |
| `tests/unit/env.test.ts`               | Config          | `envSchema` `COOKIE_SECURE`, `TRUST_PROXY`, and `CORS_ORIGINS` normalization and guards                                        |
| `tests/unit/errors.test.ts`            | Errors/guards   | Error normalizer (`AppError`, Zod, body-parser, JWT, PG SQLSTATE, 500 fallback) and `getAuthUser`/`getValidated` guards        |
| `tests/unit/email-sender.test.ts`      | Email adapter   | EmailJS method/timeout/payload, template selection, and non-2xx rejection                                                      |
| `tests/unit/schema.test.ts`            | Database schema | Exported table/enum inventory and Drizzle Relations v2 collision check                                                         |

The former `workspaces.service.test.ts` was removed because it duplicated the HTTP integration coverage for list/create/isolation/cap. Service-specific edge cases that cannot be observed over HTTP remain in `auth.service.test.ts`.

## Deployed smoke tests

The automated suite is local and deterministic. Because offline PGlite tests mock external boundaries, any feature integrating live third-party services (EmailJS, Cloudinary, `felops-ai`, OAuth providers) should include a standalone `smoke:<feature>` script in `api/scripts/` to verify real Infisical secrets and live deployed wiring.

To avoid retyping flags, copy `api/.env.smoke.example` to `api/.env.smoke` (gitignored) once and fill in `SMOKE_API_URL`, `SMOKE_ORIGIN`, `SMOKE_EMAIL`, `SMOKE_PASSWORD`, and optional `SMOKE_WORKSPACE_ID`. Both `smoke:auth` and `smoke:knowledge` load `api/.env.smoke` automatically, prompt interactively in a terminal if anything is missing, and accept CLI flags as overrides.

The API is currently deployed at `https://felops-6fae6a35a121.herokuapp.com/api/v1`. There is no deployed frontend yet, so `--origin` must be an origin already present in the deployed `CORS_ORIGINS` (or a local origin you added for frontend development).

```bash
npm run smoke:auth --prefix api -- \
  --url https://felops-6fae6a35a121.herokuapp.com \
  --origin http://localhost:5173 \
  --email smoke+unique@yourdomain.com
```

Signup mode sends a real email and prompts for the 6-digit code. To skip the prompt:

```bash
npm run smoke:auth --prefix api -- \
  --url https://felops-6fae6a35a121.herokuapp.com \
  --origin http://localhost:5173 \
  --email smoke+unique@yourdomain.com \
  --code 123456
```

To test an existing verified account without email:

```bash
npm run smoke:auth --prefix api -- \
  --url https://felops-6fae6a35a121.herokuapp.com \
  --origin http://localhost:5173 \
  --email smoke@yourdomain.com \
  --mode signin \
  --password 'YourSmokePassword123!'
```

The script verifies:

1. CORS preflight returns the exact allowed origin with credentials.
2. Sign-up or sign-in succeeds and sets the refresh cookie.
3. `GET /auth/me` works with the access token.
4. Refresh rotates the cookie.
5. Refresh from a disallowed Origin returns `403`.
6. Sign-out returns `204` and the session can no longer refresh.

It prints no tokens or cookies. Signup mode creates a real account; use a dedicated smoke inbox and prefer staging. Browser-only cookie behavior (third-party policy) still needs the frontend checklist in [Frontend integration and local development](frontend-integration.md).

### Knowledge (`smoke:knowledge`)

Verifies live Cloudinary private raw uploads/deletion (TXT, PDF, DOCX), duplicate rejection (`409`), SSRF rejection (`422`), public URL reachability, AI Service dispatch/purge, and ingestion status polling against a running server:

```bash
# Uses api/.env.smoke (defaults URL to http://localhost:3000)
npm run smoke:knowledge --prefix api
```

It creates temporary TXT, PDF, DOCX, and URL sources, checks list/detail/polling responses, and deletes all created smoke sources on exit.

## What is not covered here

These need staging or manual verification:

- Real EmailJS delivery and inbox behavior.
- Infisical secret retrieval and real environment values.
- Live Supabase migration state.
- Browser third-party cookie policy across Safari, Firefox, and Chrome.
- Multiple API instances sharing in-memory rate-limit/grace state.
- True concurrent races beyond the transactional guarantees already tested.

See [Frontend integration and local development](frontend-integration.md) for the browser/cookie staging checklist.

## Principles for readable, maintainable tests

Tests are living documentation reviewed on every PR. Optimize for a reviewer being able to scan a test file in 30 seconds and know what contracts are guaranteed.

1. **One behavior per `it(...)` with clear AAA flow:** Group by endpoint or workflow with shallow `describe` blocks (max 2 levels) and visually separate Arrange → Act → Assert. Avoid 100+ line "kitchen-sink" tests where an early failure hides later checks and state accumulates across unrelated scenarios.
2. **DAMP, not DRY (local fixture builders over walls of boilerplate):** Keep each test self-contained and explicit about the fields that matter to *that* scenario. Extract tiny default-filled builders (`seedOwner` in `test-runtime.ts`, or local `seedKnowledgeSource` / `signUpAndVerify` helpers) so 60 lines of inline DB setup never bury the assertion, while avoiding opaque cross-file test frameworks.
3. **Diagnostic assertions on matrices (`it.each` or labeled loop messages):** Use labeled `it.each(...)` when independent cases warrant separate runs (e.g., distinct validation boundaries), or pass a descriptive label as the second argument to `expect(res.status, label)` when checking a route security matrix against one seeded workspace so failures pinpoint the exact case without redundant DB resets.
4. **Never test external libraries or framework internals:** Do not test that Zod enforces `.min()`/`.max()`/`.strictObject()` on every field, that Drizzle retains column metadata you just declared, or that Express/Argon2/Helmet work internally. Test *our* custom refinements/transforms, boundary wiring (one representative `422` per feature), security invariants, and domain behavior.
5. **Avoid duplicating HTTP coverage in service tests:** Verify HTTP-observable flows once through Supertest in `tests/integration/`; reserve `tests/unit/*.service.test.ts` for edge cases that are impractical to trigger over HTTP (fake-timer expiry ordering, lockout counts, refresh grace windows, upstream outages).
6. **Truthful, deterministic assertions:**
   - Every test title must match what is actually executed (do not claim "or network failure" if only `503` is tested, and do not test lockout only after a code has already expired).
   - Never write conditional/random expectations (for example, `.toBe(code === '000000')`—compute a guaranteed-wrong value instead).
   - Never write no-op time checks (`updatedAt >= createdAt` without distinct timestamps—seed an earlier timestamp or advance a fake clock and assert `>`).
   - Assert setup calls (`expect(signUpRes.status).toBe(202)`) and assert `error.details` (`field` / `code`) on validation tests so silent setup bugs or wrong-field rejections cannot hide.
7. **Strict isolation and zero mock leaks:**
   - Rely on `restoreMocks: true` and `unstubGlobals: true` in `api/vitest.config.ts` plus `await runtime.reset()` in `beforeEach`.
   - Use `vi.spyOn(...).mockRejectedValueOnce(...)` instead of mutating object properties manually with `try/finally`.
   - When tests assign per-test `mockImplementation(...)` on standalone `vi.fn()` mocks, reset them with `vi.resetAllMocks()` (not `vi.clearAllMocks()`, which leaves implementations behind).
   - Always restore fake timers in `afterEach`.
8. **File placement & MVP prioritization (Testing Trophy):** Place tests where reviewers expect them (`env.test.ts` for config, `errors.test.ts` for error normalization). Lean on TypeScript + ESLint + PGlite HTTP integration tests for highest confidence; do not chase coverage percentages, add boilerplate tests for trivial getters, or write fake multi-connection lock-race tests against single-connection PGlite.

## Adding a test

- **HTTP contract** → add to `tests/integration/*.test.ts` with Supertest.
- **Service edge case not visible over HTTP** → add to `tests/unit/*.service.test.ts`.
- **Pure function, config, or adapter** → add to the matching `tests/unit/<concern>.test.ts` file.
- Use `runtime.reset()` in `beforeEach` and `seedUser`/`seedOwner` from `test-runtime.ts` when seeding authenticated owners.
- Mock only external boundaries with `vi.mock`; never add `NODE_ENV === 'test'` branches to `api/src`.
- Assert the stable error envelope `{ error: { code, details? } }`, not internal messages.

## Review checklist

- [ ] A failing behavior has a test that fails before the fix, and the test title truthfully matches what is asserted.
- [ ] Tests cover our own domain rules, custom refinements, and boundaries—not third-party library internals (every Zod bound, Drizzle column mirrors) or flows already covered at the HTTP layer.
- [ ] Each `it(...)` verifies one clear behavior with clean AAA structure; matrices use labeled `it.each(...)` or labeled `expect(actual, label)` messages.
- [ ] Setup uses small default-filled builders rather than walls of inline boilerplate, and setup HTTP calls assert their status.
- [ ] Assertions are deterministic and non-vacuous (no random conditionals, no `>=` timestamp no-ops, `error.details` checked where relevant).
- [ ] The test uses real SQL and migrations unless it is a pure unit/adapter test, with external boundaries mocked at the module edge (no fake repositories).
- [ ] Mocks, globals, config overrides, and fake timers cannot leak between tests (`runtime.reset()`, `vi.resetAllMocks()` for per-test `vi.fn()` implementations, `vi.spyOn` over property mutation).
- [ ] The test asserts observable behavior, not private implementation details.
