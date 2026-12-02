# Implementation plan: Workspace Knowledge

- **Status:** Done
- **Created:** 2026-11-28 · **Brief:** [brief.md](brief.md) · **Issue:** [Notion — Knowledge](https://app.notion.com/p/42315d65fe7c81c9ab62fc045c1018e2)

## 1. Goal & key decisions

Deliver the 5 Workspace Knowledge endpoints, Cloudinary private raw storage, AI Service knowledge HTTP/mock clients, and the shared `POST /webhooks/ai` receiver (`ingestion.status`) across 4 small, independently reviewable slices.

- **Owning docs:** [knowledge.md](../../features/knowledge.md), [api-design-outline.md §8](../../api/api-design-outline.md#8-knowledge-rules), [ai-service-contract.md §6 & §9](../../ai-service-integration/ai-service-contract.md), [engineering-conventions.md](../../standards/engineering-conventions.md).
- **Code blueprints:** `api/src/modules/workspaces/`, `api/src/modules/auth/`, `api/src/infra/email/email-sender.ts`, `api/tests/helpers/test-runtime.ts`.
- **External assumptions:** Cloudinary Security Settings allow raw PDF/ZIP downloads; `felops-ai` conforms to [ai-service-contract.md §6 & §9](../../ai-service-integration/ai-service-contract.md) once deployed.

### Key decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Private file storage | Cloudinary private raw uploads + 30-minute signed URLs | Keeps uploaded files private with short-lived download access for the AI Service. |
| URL reachability | Synchronous SSRF + lightweight `GET` check on create | Rejects private or broken URLs immediately instead of queuing doomed ingestion jobs. |
| UI & API alignment | Lightweight list; `assignedAgents`, `url`, and `errorMessage` on detail; no `PATCH`; no agent uploads | Serves `pen.dev`'s `Source Availability` modal and polling while enforcing `ADR-0010` (confirmed with UI/UX in Notion). |
| Unlaunched AI Service | `AI_SERVICE_MODE=mock` with `~1s` simulated completion | Unblocks local/staging development and frontend integration before `felops-ai` deploys. |
| Delivery split | 4 slices, zero DB migrations; `Create` isolated last | Tables exist; isolating `multer` + SSRF + file-signature logic in Slice 4 keeps earlier slices small and low-risk. |

## 2. Contracts & pre-deploy prerequisites

### Endpoints

- **Workspace routes** (`/api/v1/workspaces/:workspaceId/knowledge*`): require `authenticate` and workspace ownership (`404` for non-owners).
- **Internal webhook** (`POST /webhooks/ai`): requires constant-time `AI_IDENTITY_TOKEN` bearer auth (`401`); mounted directly on `api/src/app.ts` (outside `/api/v1`).

| Method & Path | `operationId` | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/v1/workspaces/:workspaceId/knowledge` | `listKnowledgeSources` | `200` paginated summaries | `401`, `404`, `422` |
| `POST /api/v1/workspaces/:workspaceId/knowledge` | `createKnowledgeSource` | `202` summary (`processing`) | `400`, `401`, `404`, `409`, `413`, `422`, `502`, `503` |
| `GET /api/v1/workspaces/:workspaceId/knowledge/:sourceId` | `getKnowledgeSource` | `200` detail DTO | `401`, `404`, `422` |
| `POST /api/v1/workspaces/:workspaceId/knowledge/:sourceId/retry` | `retryKnowledgeSource` | `202` summary (`processing`) | `401`, `404`, `409`, `422`, `502`, `503` |
| `DELETE /api/v1/workspaces/:workspaceId/knowledge/:sourceId` | `deleteKnowledgeSource` | `204` | `401`, `404`, `422`, `502`, `503` |
| `POST /webhooks/ai` | `receiveAiWebhook` | `204` | `400`, `401`, `413`, `422` |

### Dependencies, OpenAPI & pre-deploy

- **New packages:** `cloudinary` (Slice 1), `multer` + `@types/multer` (Slice 4).
- **OpenAPI:** Extend `api/scripts/generate-openapi.ts` so `openapi:generate` and `openapi:check` cover both `docs/api/openapi.client.yaml` and `docs/api/openapi.internal.yaml`. Add `url_not_allowed`, `url_unreachable`, `unsupported_file_type`, and `empty_file` to `ValidationDetail.code`. Keep existing `Auth` and `Workspaces` `operationId`s unchanged.
- **Infisical secrets:**
  - `AI_SERVICE_MODE` — `http` (default) or `mock`
  - `AI_SERVICE_BASE_URL` and `BACKEND_IDENTITY_TOKEN` — required when mode is `http`
  - `AI_IDENTITY_TOKEN` — bearer secret for `POST /webhooks/ai`
  - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- **Cloudinary setting:** Enable PDF/ZIP delivery in Security Settings so raw `.pdf` and `.docx` downloads are permitted.

## 3. Technical design & invariants

### Data, tenancy & storage

- **Schema & field mapping:** Uses existing `knowledgeSources`, `agentsKnowledgeSources`, `agents`, and `workspaces` (`api/src/database/`, zero migrations).
  - API `type` (`pdf`, `docx`, `txt`, `url`) maps to DB `sourceType` (`file` or `url`) plus `fileType` (`pdf`, `docx`, `txt`, or `null`).
  - API `availability` maps to DB `status` (`processing`, `ready`, `failed`); set `createdBy` to the authenticated user's ID on create.
  - `errorMessage` is capped at 1000 chars (`varchar(1000)`) and cleared to `null` when moving to `processing` or `ready`.
- **Tenancy & `404` details:** Every client route calls `assertWorkspaceOwnership` (`404` with `resource: 'workspace'`) and scopes queries by `workspaceId`. Missing sources return `404` with `resource: 'knowledge_source'`.
- **Redaction:** Never expose `contentHash`, `storageKey`, `storageContentType`, or signed download URLs in client responses or logs.
- **Cloudinary layout:** Store private raw objects at `workspaces/{workspaceId}/knowledge/{uuid}.{ext}` (`resource_type: 'raw'`, `type: 'private'`). Generate 30-minute `private_download_url` links with an empty `format` argument.
- **Transaction boundary:** Run all Cloudinary, URL probe, and AI Service calls strictly outside DB transactions.

### List, detail, retry & delete

- **List (`GET /knowledge`):** Supports `page` (default 1), `limit` (default 20, max 100), optional `search` (escaped `ILIKE` on `name`), `type`, and `status`. Treat empty query strings as omitted; sort `created_at DESC, id DESC`; return summary fields from [api-design-outline.md §8](../../api/api-design-outline.md#8-knowledge-rules).
- **Detail (`GET /:sourceId`):** Adds `url`, `errorMessage`, and `assignedAgents` sorted `name ASC, id ASC`.
- **Retry (`POST /:sourceId/retry`):** Conditionally update `status = 'processing'` and clear `errorMessage` only `WHERE status = 'failed'` before upstream calls (blocks concurrent double-dispatch; returns `409 SOURCE_NOT_FAILED` otherwise). Generate a fresh 30-minute signed URL for files (or use the stored URL) before calling AI retry; on signing or AI failure, restore `status = 'failed'` and the previous `errorMessage`.
- **Delete (`DELETE /:sourceId`):** Call AI Service purge first (`200`, `204`, or `404` count as purged; upstream failure returns `502`/`503` leaving row and assignments intact). Only then delete the DB row (cascades assignments) and best-effort delete the Cloudinary blob.

### Create (`POST /knowledge`)

- **Content types:** Accept `application/json` for URLs and `multipart/form-data` for files or URLs. Apply `multer` (`diskStorage` to `os.tmpdir()`) conditionally on multipart requests only, capping uploads at 10 MB (`413`).
- **URL normalization:** Allow only `http`/`https`, lowercase the host, strip fragments, default ports, and `utm_*` params, sort remaining query params, and cap at 2048 chars. Hash with SHA-256 and pre-check duplicates before probing.
- **URL reachability:** Validate DNS against private/internal ranges (`url_not_allowed`), then send a lightweight `GET` (`Range: bytes=0-0`, cancelling the body immediately) following up to 5 SSRF-checked manual redirects under one shared 10-second timeout (`url_unreachable`).
- **File validation:** Reject empty files (`empty_file`), verify magic bytes / UTF-8 (`unsupported_file_type`), SHA-256 hash raw bytes, and pre-check duplicates before uploading to Cloudinary.
- **Race & dispatch cleanup:**
  - On PG `23505` unique violation: best-effort delete any uploaded blob and return `409 DUPLICATE_SOURCE` with existing `sourceId`, `name`, and `availability` in `details`.
  - On AI dispatch failure: delete the newly inserted row, best-effort delete the blob, and rethrow `502` or `503`.

### AI webhooks (`POST /webhooks/ai`)

- **Deduplication:** Validate the envelope from [ai-service-contract.md §6.3 & §9](../../ai-service-integration/ai-service-contract.md) and claim `event_id` durably in `processed_webhook_events` (`ON CONFLICT DO NOTHING`) inside the same PostgreSQL transaction as the handler so retries, restarts, and multi-instance replicas stay idempotent.
- **Status updates:** For `ingestion.status`, update `status` and `errorMessage` (truncate `error` to 1000 chars on `failed`; clear to `null` on `ready`). Accept `chunks` without persisting (no DB column).
- **Idempotency:** Return `204` for unknown or deleted sources, ignore out-of-order `processing` updates on `ready`/`failed` sources, and log a warning + `204` for unknown future event types.
- **Mock completion wiring:** In `AI_SERVICE_MODE=mock`, register the `~1s` `unref()`'d completion callback from app/server bootstrap so `infra/` never imports `modules/`.

## 4. Delivery roadmap

Implement one slice at a time (each independently green, zero premature scaffolding for later slices). Run integration tests offline on PGlite via `createTestRuntime()` and `runtime.reset()` with mocked external boundaries.

### Slice 1 — Foundation (`feat/knowledge-foundation`)

- [x] **Done** · **Depends on:** None · **Satisfies:** Foundation for `AC-1`–`AC-7`
- **Scope:** Docs alignment, typed `413`/`502`/`503` errors, `cloudinary` env config, Cloudinary adapter, separated AI Service HTTP/mock clients, workspace ownership & pagination helpers.
- **Exports for Slices 2–4:**
  - Storage: `object-storage.ts` (`putObject`, `createPresignedDownloadUrl`, `deleteObject`)
  - AI Service: `knowledge-client.ts` (`dispatchKnowledgeSource`, `retryKnowledgeSourceIngestion`, `purgeKnowledgeSource`), `knowledge-mock-client.ts`
  - Shared: `assertWorkspaceOwnership` (`workspaces.service.ts`), `pagination.ts`, `PayloadTooLargeError` / `BadGatewayError` / `ServiceUnavailableError`
- **Session notes:** Verified lint, format, typecheck, build, 12 test files / 57 tests, `openapi:check`, docs/harness checks, and fresh-eyes review pass.

### Slice 2 — AI Webhooks (`feat/ai-webhooks`)

- [x] **Done** · **Depends on:** Slice 1 · **Satisfies:** `AC-4`, `AC-7 (partial — internal OpenAPI)`
- **Scope:** `AI_IDENTITY_TOKEN` auth middleware, `POST /webhooks/ai` receiver + durable `processed_webhook_events` dedup table/migration, `ingestion.status` handler (`ready` strictly terminal) + mock completion wiring, `openapi.internal.yaml` generation.
- **Areas:** `app.ts`, `middleware/`, `database/`, `drizzle/`, `infra/ai-service/`, `modules/webhooks/`, `modules/knowledge/`, `scripts/generate-openapi.ts`, `docs/api/openapi.internal.yaml`, `docs/database/`.
- **Key tests:** `401` token mismatch, `400`/`413` body errors, `ready`/`failed` + 1000-char truncation, stale `processing` & late `failed` non-regression, deleted source & cross-workspace `204`, transactional `processed_webhook_events` dedup + rollback-on-failure, unknown event `204`, malformed `422`, `AI_SERVICE_MODE=mock` completion.
- **Session notes:** Verified lint, format, typecheck, build, 14 test files / 103 tests, `openapi:check` (client + internal), docs/harness checks, and fresh-eyes review pass.

### Slice 3 — Knowledge Manage (`feat/knowledge-api`)

- [x] **Done** · **Depends on:** Slice 2 · **Satisfies:** `AC-1`, `AC-5`, `AC-6`, `AC-7 (partial — client OpenAPI)`
- **Scope:** List, detail, retry, and delete endpoints mounted under `/workspaces/:workspaceId/knowledge` in `api/src/routes.ts`, plus `openapi.client.yaml` sync.
- **Areas:** `routes.ts`, `modules/knowledge/`, `scripts/generate-openapi.ts`, `docs/api/openapi.client.yaml`.
- **Key tests:** Newest-first pagination, search/type/status + empty-string filters, non-owner `404`, sorted `assignedAgents`, concurrent double-retry & `503` rollback, purge-before-delete & `503` preservation.
- **Session notes:** Verified lint, format, typecheck, build, 15 test files / 116 tests, and `openapi:check`.

### Slice 4 — Knowledge Create (`feat/knowledge-api`)

- [x] **Done** · **Depends on:** Slice 3 · **Satisfies:** `AC-2`, `AC-3`, `AC-7`
- **Scope:** `multer` middleware, URL SSRF/reachability & file signature validators, `POST /knowledge` (URL + file), `openapi.client.yaml` sync, `docs/project-context.md` & work-doc wrap-up.
- **Areas:** `api/package.json`, `modules/knowledge/`, `scripts/generate-openapi.ts`, `docs/api/`, `docs/project-context.md`, `docs/work/knowledge/`.
- **Key tests:** URL normalization, SSRF, redirects, 5s timeout, PDF/DOCX/TXT magic bytes, `413` > 10 MB, `409 DUPLICATE_SOURCE` + `23505` race cleanup, AI dispatch failure cleanup.
- **Session notes:** Verified lint, format, typecheck, build, 17 test files / 129 tests, `openapi:check`, docs/harness checks, and fresh-eyes review pass.

## 5. Risks, deploy order & rollback

- **Risks & mitigations:**
  - **SSRF & slow URLs:** Per-hop DNS checks (max 5 redirects) and one shared 10-second timeout.
  - **Orphaned blobs & duplicate races:** Pre-check deduplication plus compensating cleanup on PG `23505` and AI dispatch failure.
- **Deploy order:**
  1. Populate Infisical secrets (`AI_SERVICE_MODE`, `AI_IDENTITY_TOKEN`, `CLOUDINARY_*`, plus `AI_SERVICE_BASE_URL`/`BACKEND_IDENTITY_TOKEN` if `http`) and confirm Cloudinary PDF/ZIP delivery is enabled.
  2. Apply the Slice 2 Drizzle migration (`processed_webhook_events`) via `npm run database:migrate --prefix api`.
  3. Deploy code.
- **Rollback:** Code reverts cleanly via `git revert`; the additive `processed_webhook_events` table can remain unused safely (or be dropped in a follow-up migration).
