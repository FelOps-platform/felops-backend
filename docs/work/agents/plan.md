# Implementation plan: Agents CRUD and Assignments

- **Status:** Done
- **Created:** 2026-11-29 · **Brief:** [brief.md](brief.md)

## 1. Goal & key decisions

Implement all 7 workspace-scoped Agents endpoints in [agents.md](../../features/agents.md) along with a minimal code-backed Action Catalog seam, verified on PGlite and synced to `docs/api/openapi.client.yaml`.

- **Owning docs:** [agents.md](../../features/agents.md), [api-design-outline.md](../../api/api-design-outline.md), [schema.dbml](../../database/schema.dbml), [ADR-0006](../../adr/ADR-0006-code-backed-catalogs.md), [ADR-0009](../../adr/ADR-0009-workspace-action-availability.md), [ADR-0010](../../adr/ADR-0010-workspace-only-knowledge.md).
- **Code blueprints:** [api/src/modules/workspaces/](../../../api/src/modules/workspaces/workspaces.routes.ts), [api/src/modules/auth/](../../../api/src/modules/auth/auth.routes.ts), [api/tests/helpers/test-runtime.ts](../../../api/tests/helpers/test-runtime.ts).

### Key decisions

| Decision                           | Choice                                        | Why                                                                                        |
| ---------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Turn configuration assembler       | Postpone to the AI turns sprint               | Explicitly deferred; no AI Service runtime exists yet                                      |
| AI instruction enhancer            | One-line future-work note in `agents.md` only | Keep authoring UX out of this backend CRUD slice                                           |
| Missing code-backed action catalog | Add a minimal empty `action-catalog` seam now | Ships full validation and locked-grant rules today; auto-enables tools once Actions lands  |
| `PATCH` agent response             | Return `204 No Content`                       | Matches `api-design-outline.md` rule for partial updates without server-transformed fields |

## 2. Contracts & pre-deploy prerequisites

### Endpoints

- **Auth & mount:** Mounted under `/api/v1/workspaces/:workspaceId/agents` (`Router({ mergeParams: true })`) behind Bearer `authenticate`. Non-owners or unknown workspaces return `404 NOT_FOUND` (`workspace`); missing or cross-workspace agents return `404 NOT_FOUND` (`agent`).

| Method & Path                                                   | `operationId`           | Success                      | Errors                                    |
| --------------------------------------------------------------- | ----------------------- | ---------------------------- | ----------------------------------------- |
| `GET /api/v1/workspaces/:workspaceId/agents`                    | `listAgents`            | `200` paginated summaries    | `401`, `404`, `422`                       |
| `POST /api/v1/workspaces/:workspaceId/agents`                   | `createAgent`           | `201` agent detail           | `401`, `404`, `409 DUPLICATE_NAME`, `422` |
| `GET /api/v1/workspaces/:workspaceId/agents/:agentId`           | `getAgent`              | `200` agent detail           | `401`, `404`, `422`                       |
| `PATCH /api/v1/workspaces/:workspaceId/agents/:agentId`         | `updateAgent`           | `204` no content             | `401`, `404`, `409 DUPLICATE_NAME`, `422` |
| `PUT /api/v1/workspaces/:workspaceId/agents/:agentId/actions`   | `replaceAgentActions`   | `200` final assigned actions | `401`, `404`, `422`                       |
| `PUT /api/v1/workspaces/:workspaceId/agents/:agentId/knowledge` | `replaceAgentKnowledge` | `200` final assigned sources | `401`, `404`, `422`                       |
| `DELETE /api/v1/workspaces/:workspaceId/agents/:agentId`        | `deleteAgent`           | `204` no content             | `401`, `404`, `422`                       |

### New payload & error contracts

| Endpoint                    | Input fields & bounds                                                                                 | Response / Error details                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET .../agents`            | Query `page` (1..int4 max, default 1), `limit` (1–100, default 20), `search` (max 100, default empty) | Summary fields: `id`, `name`, `instructionSummary`, `assignedActionsCount`, `createdAt`, `updatedAt`, plus standard `meta`                     |
| `POST .../agents`           | `name` (1–50), `instructions` (1–8000), optional `toolKeys` (1–100 each), optional `sourceIds` (int4) | Detail fields: `id`, `name`, `instructions`, unpaginated `assignedActions` & `assignedSources`, `createdAt`, `updatedAt`                       |
| `PATCH .../agents/:agentId` | Optional `name` (1–50) and `instructions` (1–8000); at least one required                             | `409 DUPLICATE_NAME` on workspace name conflict                                                                                                |
| `PUT .../actions`           | `toolKeys` array (1–100 each)                                                                         | Item fields: `toolKey`, `integrationKey` (nullable), `availability`, `requiresApproval`; invalid additions return `422` with per-item `params` |
| `PUT .../knowledge`         | `sourceIds` array (positive int4)                                                                     | Item fields: `id`, `name`, `description`, `type`, `availability`, `createdAt`; invalid additions return `422` with per-item `params`           |

### Dependencies, OpenAPI & pre-deploy

- **New packages:** None.
- **OpenAPI:** `docs/api/openapi.client.yaml` (add `Agents` tag, all 7 operations, and optional `params` on `ValidationDetail`; never rename existing Apidog `operationId`s).
- **Pre-deploy:** None (all 16 tables, unique indexes, and FK delete cascades already exist; no new Infisical env keys).

## 3. Technical design & invariants

### Data, tenancy & storage

- **Schema & field mapping:** Uses existing Drizzle tables in `api/src/database/` (`agents`, `agents_actions`, `agents_knowledge_sources`, `knowledge_sources`, `workspaces_integrations`, `workspace_action_settings`). Map `knowledge_sources` `sourceType`/`fileType` to API `type` (`pdf | docx | txt | url`) and `status` to `availability`.
- **Tenancy & `404` details:** Export a shared owner-only `assertOwnedWorkspace` helper from `workspaces` and run it first on every service call (`details: [{ resource: "workspace" }]`). Scope all agent queries by `(workspaceId, agentId)` and return `details: [{ resource: "agent" }]` when absent.
- **Transactions & cascades:** Run `createAgent` in one transaction and translate PG `23505` (`uq_agents_workspace_name`) to `409 DUPLICATE_NAME` via `extractPgCode`. Run `deleteAgent` as a single scoped `DELETE ... RETURNING id`, letting existing FK cascades remove agent-owned rows, detach `workspaces_channels.agent_id`, and keep `knowledge_sources`.

### Action catalog & availability

- **Catalog seam:** Expose a small read-only catalog module under `modules/actions` (`toolKey`, `integrationKey`, `sideEffect`, `defaultRequiresApproval`, `ACTION_CATALOG_VERSION = 1`), starting empty with plain `setActionCatalog` / `resetActionCatalog` helpers reset inside `createTestRuntime()` (no `NODE_ENV === 'test'` branches).
- **Derived availability:** Compute `enabled` (in catalog, `connected` integration, no `enabled = false` override), `disabled` (override `false`), or `unavailable` (`invalid` connection, unconnected, or missing from catalog with `integrationKey: null` fallback).

### Browse, assignment replacement & OpenAPI guardrails

- **Browse & ordering:** Escape `%`, `_`, and `\` before bound `ILIKE` search on `agents.name`. Truncate `instructionSummary` at 100 Unicode code points (`Array.from`) with `...` only when longer, and return `totalPages = 0` when empty. Order agents newest first, `assignedActions` by `toolKey` ascending, and `assignedSources` newest first.
- **Locked preservation on `PUT`:** Inside a transaction locking the agent row (`FOR UPDATE`), validate only newly added `toolKeys` or `sourceIds` (throwing `422 VALIDATION_ERROR` with per-item `params` on failure). Insert new grants with the catalog's `defaultRequiresApproval` without overwriting existing grants' `requiresApproval`; remove unchecked `enabled` actions or `ready` sources while preserving locked grants (`disabled`/`unavailable`/unknown) and non-ready sources (`processing`/`failed`) even when omitted.
- **Zod 4 OpenAPI safety:** Avoid `.transform()` on schemas exported to `generate-openapi.ts` (`z.toJSONSchema()` rejects transforms); deduplicate `toolKeys` and `sourceIds` via `Set` in services.

## 4. Delivery roadmap

### Slice 1 — Agent CRUD & browsing (`feature/agents-crud`)

- [x] **Done** · **Depends on:** None · **Satisfies:** `AC-1 (partial)`, `AC-2`, `AC-3 (partial)`, `AC-4 (partial)`, `AC-5`, `AC-8`
- **Scope:** Core workspace agent list, create (`name` & `instructions`), view (returning empty `assignedActions`/`assignedSources` arrays until Slice 2 so the `AgentDetail` contract stays stable), partial edit, hard delete, and client OpenAPI sync for these 5 endpoints.
- **Exports / reuses:** Exports shared `assertOwnedWorkspace` from `workspaces` and establishes the `agents` module structure for Slice 2.
- **Areas:** `api/src/modules/workspaces/`, `api/src/modules/agents/`, `api/src/routes.ts`, `api/scripts/generate-openapi.ts`, `api/tests/`.
- **Key tests:** Auth `401`, non-owner `404`, pagination/search wildcard escaping and 100-char Unicode summary, create/edit `409 DUPLICATE_NAME`, empty-patch `422`, hard-delete cascades (`workspaces_channels` detached, `knowledge_sources` preserved).
- **Session notes:** Verified on PGlite (`npm test`, `lint`, `typecheck`, `build`, `openapi:check` all passing; 9 test files / 44 tests) and passed independent fresh-eyes review. Shared `PG_INT4_MAX` promoted to `api/src/shared/constants.ts`; mounted `/workspaces/:workspaceId/agents` before `/workspaces` in `api/src/routes.ts` so `authenticate` runs once per request.

### Slice 2 — Action catalog seam & assignment endpoints (`feature/agents-assignments`)

- [x] **Done** · **Depends on:** Slice 1 · **Satisfies:** `AC-1`, `AC-3`, `AC-4`, `AC-6`, `AC-7`
- **Scope:** Add the minimal `action-catalog` seam, wire initial `toolKeys`/`sourceIds` into create and live derived sets into view, implement `PUT .../actions` and `PUT .../knowledge`, sync OpenAPI, and update `docs/features/agents.md` status banner + `docs/project-context.md`.
- **Exports / reuses:** Reuses `assertOwnedWorkspace` and the `agents` module from Slice 1; adds `action-catalog` reset in `test-runtime.ts`.
- **Areas:** `api/src/modules/actions/`, `api/src/modules/agents/`, `api/tests/helpers/test-runtime.ts`, `api/scripts/generate-openapi.ts`, `docs/features/agents.md`, `docs/project-context.md`, `api/tests/`.
- **Key tests:** Catalog availability derivation (`enabled`/`disabled`/`unavailable`/unknown fallback), transactional rollback on invalid create assignments, row-locked `PUT` preserving omitted locked grants and non-ready sources.
- **Session notes:** Added `api/src/modules/actions/action-catalog.ts` (`ACTION_CATALOG_VERSION = 1`, `getActionCatalog`, `setActionCatalog`, `resetActionCatalog`), `api/src/modules/agents/services/agent-assignments.service.ts` with row-locked `PUT .../actions` and `PUT .../knowledge`, transactional create assignments, live view derivation, optional `params` on OpenAPI `ValidationDetail`, and updated `docs/features/agents.md` + `docs/project-context.md`.

## 5. Risks, deploy order & rollback

- **Risks & mitigations:**
  - **Empty catalog until Actions lands:** `POST /agents` accepts empty/omitted `toolKeys`; `setActionCatalog` lets PGlite tests cover all states now, and registering real tools later requires zero edits to `agents`.
  - **Concurrent assignment edits:** Mitigated by locking the parent agent row (`FOR UPDATE`) inside each `PUT` transaction and computing deletions strictly from unlocked rows.
  - **Zod 4 OpenAPI schema drift:** Mitigated by avoiding `.transform()` on exported schemas and gating on `npm run openapi:check --prefix api`.
- **Deploy order:** Standard deploy (no pre-deploy steps).
- **Rollback:** Clean `git revert` (zero database migrations) and regenerate `docs/api/openapi.client.yaml`.
