# Engineering conventions

These are the cross-cutting rules for Backend API and data work. The
[API outline](../api/api-design-outline.md) owns concrete envelopes, status codes, pagination, and
formatting; [schema.dbml](../database/schema.dbml) owns the data model. This page owns rules that
neither states in full and resolves conflicts between them.

Use these conventions when designing, planning, or implementing a Backend change; link here or to the
owning section instead of restating them.

## API behavior

- **Idempotent by default.** Use `PUT` for create or replace at a known ID and `POST` only when
  the server assigns the ID.
- **Hard delete by default.** Archive or soft delete needs an explicit decision recorded in the
  owning document or an ADR.
- **Derive, do not store.** Computed values such as action availability are calculated from
  registry membership, connection status, and workspace setting.
- **Do not key collections by ID.** Return arrays of groups that carry their own ID and label.
- **Fixed sets use enums; open labels use strings.** Adding an enum value needs a migration.
- **Return only client-consumable fields.** Client API responses must not expose internal service
  identifiers (such as AI Service `job_id`s, object-storage keys, or idempotency keys) or fields
  the frontend has no workflow or endpoint to consume; validate them at the internal boundary and
  return only the client-facing resource DTO.
- **UTC everywhere.** Use ISO 8601 timestamps in API payloads.

The [API outline](../api/api-design-outline.md) sections 3 and 4 own naming, envelopes, pagination,
status codes, and error details. Follow them rather than copying them.

### Constants & Magic Values

- Extract non-obvious domain or protocol literals (TTLs, OTP lengths, retry/rate limits, pagination
  bounds, header/cookie names, error codes) into named `UPPER_SNAKE_CASE` constants or `as const`
  objects (prefer `as const` over TS `enum`).
- **Colocate by default**: Place feature-specific constants in
  `api/src/modules/<feature>/<feature>.constants.ts`; use `api/src/shared/constants.ts` only for
  truly cross-cutting app constants. Never create a single catch-all global constants file.
- **Env vs. Constants**: Values that vary by environment or ops config belong in
  `api/src/config/env.ts`, not `*.constants.ts`.
- **No pointless extraction**: Do not extract trivial literals (`0`, `1`, `''`), standard HTTP
  status codes, or single-use values/payloads. Extract a constant only when the value is
  non-obvious, reused, or part of a shared contract.

### Dependencies & Standard Libraries

- **Check Node built-ins and `api/package.json` first**: Before writing a utility or installing a
  package, check Node.js built-ins (`node:crypto`, `fetch`, `AbortSignal.timeout`,
  `structuredClone`, `URL`) and existing dependencies in `api/package.json`.
- **Never hand-roll security, protocol, or parsing primitives**: Always use established, maintained
  libraries for cryptography, password hashing, JWT/OAuth handling, rate limiting, schema
  validation, and non-trivial parsing or timezone math.
- **No packages for trivial helpers**: Do not install a dependency for a small, self-contained pure
  function (under ~15–20 lines) or add a package that overlaps with an already-installed library.
- **Understand library internals & idiomatic APIs before integrating**: Before adopting or wrapping a
  dependency, read the installed package's types and relevant runtime source—not just option names—
  so you use its idiomatic flow rather than fighting it. Explicitly verify lifecycle semantics such
  as timeout coverage across headers vs. body reads, status-code predicate edges (e.g., `2xx`
  bypasses), stream cleanup, and whether error wrappers buffer response bodies containing PII.
- **Justify new dependencies**: Only add a new package to `api/package.json` when the problem
  warrants a library, the package is actively maintained with native TypeScript types, and no
  existing dependency already covers it.

### Functions vs. Classes

- **Default to plain exported functions with zero `deps` threading**: Write routes
  (`export const <feature>Router = Router()`), controllers (`(req, res)`), services, repositories
  (`tx: DbExecutor = getDb()`), middleware, and utilities as plain named exported functions.
  Initialize runtime singletons once at startup (`loadEnv()`/`getConfig()`,
  `initDatabase()`/`getDb()`, `initLogger()`/`getLogger()`). Do **not** wrap routers, controllers,
  services, or repositories in `createX(deps)` factories or thread a `deps` object through layers.
- **Reserve classes for `Error` hierarchies**: Use classes only for `AppError` subclasses; write
  plain exported functions everywhere else. Never write stateless controller, service, or repository
  classes, and never pass class methods unbound as callbacks.

### Readability, Simplicity & Maintainability

- **Simplicity, YAGNI, AHA & zero dead code**: Favor the simplest, flattest readable code that satisfies
  the current PR's contract. Avoid Hasty Abstractions (AHA)—prefer small local duplication over a
  premature or leaky helper until a second real caller proves the shared shape. Never add speculative
  abstractions, unused parameters for hypothetical future providers/callers, pass-through wrappers,
  unused exports, or premature hooks/seams ahead of a real caller. Actively review and trim
  unnecessary indirection before committing.
- **Deep modules & low cognitive load**: Design modules with narrow, intent-revealing interfaces that
  hide internal complexity downward so callers stay simple. Avoid shallow pass-through wrappers and
  micro-file fragmentation (3–5 line files that only add file-hopping) where adjacent layers share
  the same abstraction without adding value.
- **Promote shared contracts centrally**: When an error shape, contract union, or utility repeats
  across modules, promote it into its owning shared module (`api/src/errors/`,
  `api/src/middleware/`, `api/src/shared/`) with strong types—and reuse it in OpenAPI generation—
  instead of repeating raw constructors or module-local wrapper helpers.
- **Parse at boundaries, ban unsafe casts & make illegal states unrepresentable**: Parse and normalize
  untrusted input once at every boundary (HTTP, webhooks, env, upstream responses) with Zod into
  narrow types and discriminated unions rather than passing loose optional bags downstream. Prefer
  `readonly` / `as const` data, avoid `any` and forced `as` casts, and design types so invalid states
  cannot be represented. Separate operational `AppError` failures from programmer/invariant
  violations—throw loudly on impossible states instead of silently defaulting, and never expose
  internal env var names or config errors as client-facing `AppError` messages.
- **Separate pure logic from side effects & prefer immutability**: Keep mapping, formatting, policy
  derivation, and domain calculations in pure, side-effect-free functions so they are easy to read
  and unit-test without DB or HTTP setup; keep I/O (Drizzle queries, outbound HTTP, config reads) at
  module edges. Do not mutate caller-owned inputs or shared objects in place—return new values.
- **Error-cause & observability hygiene**: Throw typed `AppError` subclasses for operational failures
  and attach `{ cause: err }` whenever wrapping lower-level exceptions so root causes survive
  debugging. Never swallow errors with a bare `catch {}` unless an explicit comment explains why
  failure is intentionally ignored. Log structured context (`reqId`, IDs, action) with zero PII,
  tokens, or raw SQL.
- **Delete dead code aggressively**: Remove unused exports, obsolete helpers, commented-out code, and
  redundant tests immediately. Git history preserves removed code; keeping dead code in the tree
  adds cognitive load and false search hits.
- **Object params for multi-arg or same-type inputs**: Any function taking more than 3
  parameters—or 2+ adjacent parameters of the same primitive type (e.g., `workspaceId`, `agentId`)—
  must accept a single typed object parameter (`{ workspaceId, agentId }`) to prevent silent
  argument swaps.
- **Explicit data-access naming contract**:
  - `findX(...)` returns `X | null` (absence is valid).
  - `getX(...)` returns `X` or throws `NotFoundError` (never returns `null`).
  - `assertX(...)` returns `void` or throws a domain `AppError`.
  - Prefix booleans with `is`, `has`, `can`, or `should`.
- **Flat control flow, single level of abstraction & cohesive modules**: Prefer early returns and
  guard clauses (max 2–3 nesting levels) so the happy path reads linearly at one level of abstraction.
  Split functions that mix orchestration with low-level mapping or exceed ~50 lines (roughly one screen),
  and split multi-workflow services (> ~250 lines) into `modules/<feature>/services/<workflow>.service.ts`.
  Reuse existing `middleware/`, `errors/`, and module helpers rather than copying logic.
- **Pure adapters & isolated variants**: Place internal platform clients (`infisical`, transactional
  `email`, storage, AI Service) under `api/src/infra/`; reserve `modules/integrations/` strictly for
  customer-connected integrations. Keep transport/SDK adapters pure—when an adapter must support
  multiple providers or runtime modes (including an authorized mock/stub), isolate each variant in
  its own sibling module behind a thin selector facade so the real adapter carries zero mode state.
  Configure global SDK singletons once (at startup or lazily once), never mutating global SDK state
  on every request. Isolate callback/stream-to-Promise bridging into small flat helpers, and check
  native SDK controls before hand-rolling wrappers or `as` casts on `unknown` responses.
- **Bounded outbound I/O & failure hygiene**: Bound every external network/SDK call with an explicit
  total timeout (never unbounded per-hop timeouts across redirects/retries), cancel or consume
  unread response streams, disable blind auto-redirects (`redirect: 'manual'`) for internal services
  and untrusted URLs, and classify upstream failures consistently (transient/timeout/5xx/429 →
  `503 UPSTREAM_UNAVAILABLE`; unusable/unexpected response → `502 UPSTREAM_INVALID_RESPONSE`).
  Design explicit compensating cleanup or idempotent retry behavior for multi-step side effects.
- **Transaction boundaries & rollback awareness**: Never throw inside `getDb().transaction(...)`
  when a write inside that transaction must persist—return a discriminated outcome so PostgreSQL
  commits the write, then throw `AppError` outside. Keep CPU-heavy work (Argon2id) and external I/O
  outside DB transactions so connections and row locks are released quickly.
- **Minimize DB round-trips (PGlite hides network latency)**: Never issue sequential `SELECT`
  round-trips when a single PK/indexed `LEFT JOIN` can validate a parent–child chain (e.g.,
  `workspace → agent → conversation`) and identify which resource is missing. Outside a single
  transaction (where one connection serializes queries), run independent read lookups concurrently
  with `Promise.all(...)`.
- **Schema-inferred types & shared PG error inspection**: Derive repository row types from Drizzle
  (`typeof table.$inferSelect`) instead of hand-copying column interfaces. Inspect PostgreSQL
  SQLSTATE codes via `extractPgCode` and `PG_ERROR_CODES` in `src/errors/error-normalizer.ts`.
- **Ephemeral process memory vs. durable state**: Treat in-process memory (`Map` caches, timers,
  rate-limit counters) as volatile, single-instance optimizations—never as the source of truth for
  correctness or side-effect safety. In-memory stores are acceptable only when losing state on
  restart or splitting it across replicas degrades gracefully (for example, a short-lived refresh
  grace window, single-instance rate limits, or short-circuiting already-idempotent DB state
  updates), and every in-memory `Map` must enforce a max-entry cap and TTL expiry pruning. Whenever
  losing or splitting state could cause duplicate external side effects (outbound messages, tool
  calls, billing) or bypass a security/business invariant, enforce idempotency durably in
  PostgreSQL inside the same transaction (unique constraint or ledger table) or a shared store.
- **Readable, isolated behavior tests (no test-conditioned code or fake repositories)**: Never branch
  on `NODE_ENV === 'test'`, define `TEST_*` constants, or add test-only bypass flags in `api/src/`
  (bootstrap/test reset seams such as `initConfig`, `setDatabase`, and `clearAuthStores` are allowed).
  Never execute network/DB I/O at module import time, and never write `InMemory*Repository` fakes—test
  observable behavior, error envelopes, tenancy, and failure paths against real PostgreSQL via
  `api/tests/helpers/test-runtime.ts` (`PGlite`). Write focused, scannable AAA/DAMP tests rather than
  100+ line kitchen-sink tests or noisy single-assertion boilerplate; follow the full testing rules
  in [Backend testing strategy](../development/testing.md).
- **Top-down file order, typed boundaries, & why-only comments**: Order files as imports →
  types/schemas → exported public functions → private helpers. Read validated input and auth context
  through `getValidated(res)` and `getAuthUser(res)`. Declare explicit return types on exported
  service, repository, and shared functions. Reserve comments for non-obvious invariants, security
  assumptions, workarounds, or ADR references—never comment what code literally does.

### Refactoring & Code-Evolution Principles

- **Separate hats (behavior-preserving refactoring vs. feature/bug work)**: Never mix structural
  refactoring with behavior changes or new features in the same step or commit. While refactoring,
  keep external contracts, HTTP envelopes, status codes, database effects, and observable behavior
  identical.
- **Small, verified micro-steps behind a green test net**: Make one small structural transformation
  at a time (rename, extract helper, flatten nesting, tighten type, inline shallow wrapper) and
  re-run tests, typecheck, and lint after each step so any accidental regression is isolated
  immediately.
- **Rule of Three & scoped opportunistic cleanup**: Follow AHA (Avoid Hasty Abstractions)—wait until
  a third real caller or genuine maintenance pain proves a shared abstraction before extracting one.
  Leave files you already touch slightly cleaner (Boy-Scout Rule), but never expand a feature PR into
  an unrelated repo-wide cleanup.
- **Refactor boundaries, not just file layout**: When splitting a module or extracting a variant or
  helper, redesign the seam instead of mechanically moving code across files—pass already-narrowed,
  non-optional inputs across the boundary rather than letting the extracted module re-read ambient
  config or repeat defensive checks. If defensive `if (!x)` guards appear for a value guaranteed in
  that state, tighten the upstream type (such as a discriminated union) instead of keeping redundant
  runtime checks downstream, and trim any single-use wrapper left behind by the split. Likewise, keep
  case dispatch in one owner: never pre-branch in a caller to re-implement a case that the callee
  already handles—either combine the guard and delegate once, or narrow the callee's input type so
  the handled case cannot be passed in.
- **Target real code smells, not cosmetics**: Prioritize refactors that reduce cognitive load or
  change amplification: *Long Functions* (> ~50 lines or mixing abstraction levels), *Duplicated
  Logic* (3+ occurrences), *Long Parameter Lists / Data Clumps* (bundle into typed objects),
  *Shallow / Pass-Through Wrappers* (inline or deepen), *Feature Envy* (move logic next to its data),
  *Mysterious Names*, *Dead Code*, and *Leaky Boundaries* (SDK/library details escaping `infra/`).
- **Trust third-party libraries at their boundary**: Keep external SDKs behind thin `infra/` adapters
  so upgrades stay localized, and rely on mature libraries (Zod, Drizzle, Express, `jose`, `argon2`)
  for their own internals rather than wrapping or re-testing library primitives.

### Quick Do / Don't (copy live blueprints)

Before creating a new module, read the live blueprints: `api/src/modules/workspaces/` (minimal CRUD
+ auth), `api/src/modules/auth/` (multi-workflow services + transactions), and
`api/tests/helpers/test-runtime.ts` (PGlite setup).

| Area | Do | Don't |
| --- | --- | --- |
| Simplicity & scope | Write flat, minimal, deep modules for the current PR; prefer AHA (Rule of Three); delete dead code immediately | Add unused exports, premature hooks/seams, shallow pass-through wrappers, or commented-out code |
| Types, purity & errors | Parse once at boundaries into discriminated unions; keep pure logic separate from I/O; preserve error `cause` | Leak `any` or unsafe `as` casts, mutate caller inputs, swallow errors silently, or mix I/O into pure mappers |
| Refactoring | Keep refactors strictly behavior-preserving in small verified steps; redesign seams and inline shallow wrappers | Mix structural refactors with behavior changes, move code without tightening seams, or expand PR scope into unrelated files |
| Layers & wiring | Export plain routers, `(req, res)` handlers, services, and `findX(input, tx = getDb())` | Wrap layers in `createX(deps)` factories, thread `deps`, or write repository classes |
| Shared contracts | Promote recurring errors, unions, and helpers to `errors/`, `middleware/`, or `shared/` | Repeat raw `new AppError(status, ...)` calls, local wrappers, `res.locals` casts, or silent invariant defaults |
| Adapters & I/O | Keep transport adapters pure; isolate alternate modes/providers; set total timeouts & cancel unused streams | Mix mock/stub state into real adapters, leave timeouts unbounded, or follow untrusted redirects blindly |
| Transactions | Return a discriminated outcome when a write must persist; keep hashing and I/O outside `transaction(...)` | Throw inside a transaction after a write that must commit, or hold locks across network/CPU work |
| Tests | Write focused AAA/DAMP tests for our own rules and contracts on PGlite ([testing.md](../development/testing.md)) | Test external libraries (every Zod bound, Drizzle column mirrors), duplicate HTTP tests in service specs, or build fake repos |

## Data naming and types

- Plural table names; link tables join two plural entities.
- `id int [pk, increment]`; foreign keys use `<entity>_id`; stable slugs use `*_key`.
- Enums use `<domain>_<property>` with lowercase `snake_case` values, except HTTP method values
  such as `GET`.
- Add `created_at` where creation time matters and `updated_at` on editable rows.
- Entity state uses `is_*` (for example, `is_verified`). Use `varchar(n)` for bounded text, `text`
  for long content, and `varchar(2048)` for URLs.
- Hard deletes cascade through foreign keys. For workspace knowledge, request vector purge before
  deleting the source. A failed purge keeps the source and assignments for retry; a successful
  purge removes the source, assignments, metadata, and private object.
- Internal services get distinct sub-resources when they need a different representation.

[schema.dbml](../database/schema.dbml) owns the tables, columns, enums, and relationships.

## Security and credentials

- Encrypt secrets at rest; never store credentials in plaintext.
- Provider credentials never leave the Backend. Tokens never appear in frontend URLs, browser
  storage, or logs.
- Hash passwords with Argon2id; never store or log plaintext credentials.
- Keep access tokens short-lived; store refresh tokens and auth codes as hashes; rotate refresh
  tokens; revoke sessions on sign-out and password reset.
- Keep sign-in responses generic to avoid credential enumeration. Sign-up, resend, and
  password-reset requests may return the explicit `404`/`409` codes documented in the auth
  workflow so the client can route users; rate-limit all of these flows.
- Workspace resources for non-members return `404 NOT_FOUND`; `403 FORBIDDEN` is for role
  restrictions when membership is modeled.
- The AI Service calls the Backend API; it does not write PostgreSQL directly.

The [authentication design](../features/auth.md) owns the auth workflows and token rules. The
[architecture](../architecture.md) and
[AI Service contract](../ai-service-integration/ai-service-contract.md) own the service
boundaries.

## Localization

Per [ADR-0012](../adr/ADR-0012-backend-localized-catalog-metadata.md), apply a three-tier ownership
split when deciding whether text is localized on the frontend or Backend:

1. **Finite, mostly static enums → frontend localization.** The Backend validates, filters, and
   returns stable lowercase slugs (`category`, `sideEffect`, `availability`, `connectionStatus`,
   `knowledge.type`, `channel_type`); the frontend translates them alongside static UI chrome and
   error/status copy.
2. **Proper-noun brand names → canonical Backend string.** Integration brand names (`Shopify`,
   `Slack`, `Salesforce`) stay untranslated across locales (`integrationName`, integration `name`).
3. **Extensible per-item catalog copy → Backend localized.** Copy that grows with each new catalog
   entry (action `name` and `shortDescription`, integration `description`) lives in the Backend code
   catalog with compile-time required entries for every supported locale (`en`, `ar`), resolved from
   `Accept-Language` with `en` fallback.

LLM-facing action descriptions remain internal to the AI Service and are never returned to clients.
Historical or removed catalog entries return `null` labels so the frontend falls back safely to raw
keys without hiding rows or removing existing grants.

See the [API outline](../api/api-design-outline.md) for the response rules.

## Documentation and maintenance

Feature pages, API references, and schema changes follow the
[documentation conventions](document-conventions.md); record durable decisions in
[docs/adr](../adr/README.md). When a rule changes, update the owning document first; do not add a
second copy to a skill, brief, or feature page.

### Commit Hygiene

- **Split multi-concern work into cohesive, checked commits.** Do not lump documentation, shared
  framework/middleware scaffolding, external integrations, and multiple feature modules into a
  single monolithic commit.
- Group each commit around one logical layer or concern (for example: design/convention docs →
  shared API foundation → integration adapter → feature module + tests → work-doc/context updates),
  keeping every commit passing its relevant checks.
- Stage only the paths belonging to that unit; never commit plan-only work or failing code.
