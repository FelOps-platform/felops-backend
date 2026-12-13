# Implementation plan: Actions & Approvals

- **Status:** Done
- **Created:** 2026-12-07
- **Brief:** [brief.md](brief.md)
- **Issue:** [Notion — Actions & Approvals](https://app.notion.com/p/Actions-Approvals-42315d65fe7c811c9950da7097f07ec7)

## 1. Goal & key decisions

Deliver workspace Actions, Executions, and Approvals APIs (7 client routes), internal AI Service catalog and tool execution (2 routes), approval webhooks on `POST /webhooks/ai`, and the internal provider seam for Spec 1A across 3 independently shippable slices.

### Key decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Catalog metadata | 3-tier localization (`category` enum, canonical `integrationName`, localized `translations`) | Follows [ADR-0012](../../adr/ADR-0012-backend-localized-catalog-metadata.md); never leaks LLM descriptions. |
| Approval summaries | Freeze `{ en, ar }` JSONB snapshot in `approvals.effect_summary` on creation | Keeps Approvals localized in Arabic with audit immutability. |
| Approval model | Per-agent `agents_actions.requires_approval` + async AI resume | Matches [approvals.md](../../features/approvals.md) and [ADR-0005](../../adr/ADR-0005-async-ai-service-v3.md). |
| Repeat decisions | Always `409 ALREADY_DECIDED`; accepted returns `202` | Matches [approvals.md](../../features/approvals.md) and prevents double-dispatch. |
| Spec 1A dependency | Define minimal provider/executor seam in Slice 1 | Unblocks this task ahead of Spec 1A. |
| `POST /webhooks/ai` | Extend PR #8 receiver with approval events only | Reuses `authenticateAi` and `processed_webhook_events`; `message.final` stays in Conversations. |
| Sparse availability | Disable upserts `enabled = false`; enable deletes the row | Follows [ADR-0009](../../adr/ADR-0009-workspace-action-availability.md) ("no row means enabled"). |
| Invalid-connection toggle | Reject both enable and disable with `409 ACTION_UNAVAILABLE` | Matches [actions.md](../../features/actions.md) healthy-connection rule. |
| Read-only idempotency | `202` while `running`; reset row to `running` if terminal | Runs live after completion ([§4.3](../../ai-service-integration/ai-service-contract.md#43-idempotency)) with zero schema changes. |
| Execution redaction | Omit `toolArguments` and `result` JSONB from client lists | Prevents leaking sensitive provider payloads ([ADR-0004](../../adr/ADR-0004-backend-owned-tool-execution.md)). |
| Unlaunched AI Service | Support `AI_SERVICE_MODE=mock` in `approvals-client` | Mirrors `knowledge-client` so local/staging works before `felops-ai`. |

### Context & blueprints

**Owning docs**
- Features: [actions.md](../../features/actions.md), [approvals.md](../../features/approvals.md), [agents.md](../../features/agents.md)
- Contracts & schema: [api-design-outline.md](../../api/api-design-outline.md), [ai-service-contract.md](../../ai-service-integration/ai-service-contract.md), [contract-updates-pending.md](../../ai-service-integration/contract-updates-pending.md), [schema.dbml](../../database/schema.dbml)
- Decisions: [ADR-0012](../../adr/ADR-0012-backend-localized-catalog-metadata.md)

**Code blueprints**
- `api/src/modules/agents/` — workspace-scoped CRUD and action assignments
- `api/src/modules/webhooks/` — AI webhook receiver and dedup ledger
- `api/src/infra/ai-service/knowledge-*.ts` — `http` + `mock` AI Service client pattern
- `api/tests/helpers/test-runtime.ts` — offline PGlite harness

**External assumptions**
- `felops-ai` aligns with [ai-service-contract.md](../../ai-service-integration/ai-service-contract.md) and [contract-updates-pending.md](../../ai-service-integration/contract-updates-pending.md).
- Spec 1A ([Integrations & Shopify](https://app.notion.com/p/Integrations-Shopify-42c15d65fe7c80c0a3e1fb3e5ac8d510)) will plug Shopify into the Slice 1 provider seam.
- `pen.dev` covers Actions screens (list, detail drawers, toggle modals); Approvals and Executions screens are not yet designed there.

## 2. Contracts & pre-deploy prerequisites

### Endpoints

| Surface | Auth | Mount point |
| --- | --- | --- |
| `/api/v1/workspaces/:workspaceId/*` | Bearer `authenticate` + `assertOwnedWorkspace` (`404` if non-owner) | Before `/workspaces` in `api/src/routes.ts` |
| `/internal/*` & `/webhooks/ai` | Constant-time `authenticateAi` (`AI_IDENTITY_TOKEN`) | Directly on `api/src/app.ts` |

| Slice | Method & Path | `operationId` | Success | Key errors |
| --- | --- | --- | --- | --- |
| 1 | `GET .../actions` | `listWorkspaceActions` | `200` list + stats | `401`, `404`, `422` |
| 1 | `GET .../actions/:toolKey` | `getWorkspaceAction` | `200` detail | `401`, `404`, `422` |
| 1 | `PUT .../actions/:toolKey/availability` | `setWorkspaceActionAvailability` | `200` updated | `401`, `404`, `409 ACTION_UNAVAILABLE`, `422` |
| 2 | `GET /internal/catalog` | `getInternalCatalog` | `200` catalog | `401`, `422` |
| 2 | `POST /internal/workspaces/:workspaceId/tools/call` | `callInternalTool` | `200` / `202` | `401`, `404`, `409`, `422` |
| 2 | `GET .../executions` | `listWorkspaceExecutions` | `200` list | `401`, `404`, `422` |
| 2 | `GET .../agents/:agentId/executions` | `listAgentExecutions` | `200` list | `401`, `404`, `422` |
| 3 | `POST /webhooks/ai` (extended) | `receiveAiWebhook` | `204` | `401`, `422` |
| 3 | `GET .../agents/:agentId/approvals` | `listAgentApprovals` | `200` list | `401`, `404`, `422` |
| 3 | `POST .../approvals/:approvalId/decision` | `decideApproval` | `202` approval | `401`, `404`, `409 ALREADY_DECIDED`, `422`, `502`, `503` |

### New payload shapes

- **Slice 1 & 2 (Actions & Executions):** Generated in [openapi.client.yaml](../../api/openapi.client.yaml).
- **Internal & webhooks:** Generated in [openapi.internal.yaml](../../api/openapi.internal.yaml); follows [ai-service-contract.md](../../ai-service-integration/ai-service-contract.md) and [contract-updates-pending.md](../../ai-service-integration/contract-updates-pending.md).
- **Pending Slice 3 client shape:**

```jsonc
// GET .../agents/:agentId/approvals (?page&limit&status=pending|decided|approved|rejected)
// POST .../approvals/:approvalId/decision (body: { decision, note? } -> 202 { data: approval })
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "agentId": 7,
  "conversationId": 101,
  "toolKey": "shopify__refund_order",
  "actionName": "Refund Order",
  "integrationKey": "shopify",
  "integrationName": "Shopify",
  "params": { "orderId": "1042", "amount": 250 },
  "effectSummary": "Refund 250 for Shopify order 1042.",
  "status": "pending",
  "decidedBy": null, // { id, name } once decided
  "note": null,
  "requestedAt": "2026-12-09T10:00:00.000Z",
  "decidedAt": null
}
```

### Dependencies, OpenAPI & pre-deploy

**New packages**
- None.

**OpenAPI**
- Add `Actions`, `Executions`, and `Approvals` to `docs/api/openapi.client.yaml`.
- Add `Internal` (`/internal/*`) and approval webhook variants to `docs/api/openapi.internal.yaml`.
- Keep existing `operationId`s unchanged and avoid `.transform()` on exported Zod schemas.

**Pre-deploy**
- Apply `20261209104956_approvals_localized_effect_summary` (`approvals.effect_summary` → `jsonb`, already applied to Supabase).
- Confirm PR #8's `20261201115153_add_processed_webhook_events` migration and `AI_SERVICE_*` / `AI_IDENTITY_TOKEN` secrets exist.

## 3. Technical design & invariants

### Spec 1A seam & shared catalog

**Catalog (`modules/actions/action-catalog.ts`)**
- Exports `ACTION_CATALOG_VERSION = 1` and `ActionCatalogEntry` (full interface implemented in Slice 1).
- Exports one pure `deriveActionAvailability` helper reused by `actions` and `agents`.

**Locale resolution (`shared/locale.ts`)**
- Parses RFC 9110 `Accept-Language` into `en` or `ar`, defaulting unsupported or missing headers to `en`.
- `AgentAssignedActionDto` includes localized display fields (`null` for removed legacy tools).

**Provider seam (`modules/integrations/provider-registry.ts`)**

| Export | Purpose |
| --- | --- |
| `findWorkspaceConnectionStatus` | Reads a workspace's connection status for one integration. |
| `lockWorkspaceConnectionStatus` | Locks the connection row (`FOR UPDATE`) during availability toggles. |
| `listWorkspaceConnections` | Lists connected and invalid integrations for a workspace. |
| `markWorkspaceConnectionInvalid` | Marks a connection `invalid` after a provider `401`. |
| `executeProviderTool` | Runs a provider tool and returns a typed outcome (`ok`, `auth_failed`, `not_connected`, `transient`, `terminal`). |
| `registerProviderExecutor` / `resetProviderExecutors` | Test hooks wired into `test-runtime.ts`. |

### Workspace actions & execution history

**Actions list & detail**
- Lists non-deprecated tools for integrations present in `workspaces_integrations` (`connected` or `invalid`).
- Computes unfiltered `stats` before applying search and exact query filters (empty strings omitted).
- Sorts the list by `integrationKey ASC, toolKey ASC`.
- Sorts detail's `assignedAgents` by `name ASC, id ASC`.
- Detail returns `404` (`resource: 'action'`) if unknown, deprecated, or never connected.

**Execution history**
- Scoped by `workspaceId` (and `agentId` on agent route, `404 agent` if missing).
- Joins `agents` for `agentName` and enriches `actionName`/`integrationName` from the catalog (`null` if removed).
- Sorts `created_at DESC, id DESC` and omits `toolArguments` and `result`.

### Tool call orchestration (`POST /internal/workspaces/:workspaceId/tools/call`)

```mermaid
sequenceDiagram
  participant AI as AI Service
  participant API as Backend tools/call
  participant DB as PostgreSQL
  participant P as Provider Executor

  AI->>API: POST /internal/.../tools/call (idempotencyKey)
  API->>DB: Validate workspace, agent, conversation, grant & setting
  API->>DB: Claim execution row (status = running)
  alt Duplicate still running
    API-->>AI: 202 { status: running }
  else Side-effecting duplicate already terminal
    API-->>AI: 200 { stored succeeded/failed result }
  else Claimed (or read-only reset to running)
    API->>P: Execute (20s total timeout, up to 3 total attempts)
    alt auth_failed (401)
      API->>DB: Mark connection invalid + fail execution
      API-->>AI: 200 { failed: integration_not_connected }
    else Succeeded
      API->>DB: Store result + status = succeeded
      API-->>AI: 200 { succeeded, result }
    else Terminal or retries exhausted
      API->>DB: Store error + status = failed
      API-->>AI: 200 { failed, error }
    end
  end
```

**Pre-execution checks (no execution row created)**
- `404` for missing `workspace`, `agent`, or `conversation`.
- `422 VALIDATION_ERROR` for unknown, deprecated, mismatched tool, or invalid `arguments`.
- Existing matching `(workspaceId, idempotencyKey)` rows that are `running` (`202`) or terminal `write` (`200` stored receipt) return immediately before checking live grants/settings (mismatched tool/agent/conversation returns `409 CONFLICT`).
- `422 ACTION_UNAVAILABLE` if ungranted or disabled before starting any new execution or live read re-run.

**Idempotency rules**

| Tool side effect | Existing row state | Response / Action |
| --- | --- | --- |
| `write` (`side-effecting`) | `running` | Return `202` (`running`) |
| `write` (`side-effecting`) | `succeeded` or `failed` | Return `200` with stored result/error |
| `read` (`read-only`) | `running` | Return `202` (`running`) |
| `read` (`read-only`) | `succeeded` or `failed` | Atomically reset row `WHERE status <> 'running'` → run live |

**Provider outcomes**

| Outcome | Retries | Connection state | Persisted execution |
| --- | --- | --- | --- |
| `ok` (verified by provider adapter) | None | Unchanged | `succeeded` + `result` (capped at `64 KB` UTF-8 JSON; oversized fails with `RESULT_TOO_LARGE`) |
| `not_connected` | None | Unchanged | `failed` (`integration_not_connected`, `retryable: false`) |
| `auth_failed` (`401`) | None | Set `invalid` | `failed` (`integration_not_connected`, `retryable: false`) |
| `transient` | Up to 3 total attempts (2 retries: 200/400ms) | Unchanged | `failed` (provider code, `retryable: true`) |
| `terminal` or unexpected throw | None | Unchanged | `failed` (`retryable: false`; never leave `running`) |

**Internal catalog (`GET /internal/catalog`)**
- Maps `read` → `read-only` and `write` → `side-effecting`.
- Emits `input_schema` via `z.toJSONSchema()` and omits summary templates ([contract-updates-pending.md](../../ai-service-integration/contract-updates-pending.md)).
- Includes `deprecated: true` tools when `full=true`.

### Approvals webhooks & decision resume

```mermaid
sequenceDiagram
  participant AI as AI Service
  participant API as Backend
  participant DB as PostgreSQL
  participant User as Workspace Owner

  AI->>API: POST /webhooks/ai (approval.required)
  API->>DB: Tx: claim event_id + insert pending approval (no execution)
  API-->>AI: 204

  User->>API: POST .../approvals/:id/decision (approved/rejected)
  API->>DB: Conditional UPDATE WHERE status = pending
  API->>DB: Build live agent_config (enabled tools + ready sources)
  API->>AI: POST /workspaces/:id/approvals/:id/decision
  alt AI returns 202 { job_id }
    API-->>User: 202 { data: approval }
  else AI returns 502 / 503
    API->>DB: Compensating UPDATE back to pending
    API-->>User: 502 / 503
  end
```

**Webhooks (`POST /webhooks/ai`, inside `claimWebhookEvent` tx)**
- `approval.required`:
  - Verifies conversation belongs to `(workspace_id, agent_id)` (logs + `204` if deleted).
  - Accepts optional `data.effect_summary` ([contract-updates-pending.md](../../ai-service-integration/contract-updates-pending.md)).
  - Renders frozen `{ en, ar }` JSONB snapshot from `translations[locale].effectSummaryTemplate` + `params` (fallback to webhook `effect_summary` or `tool_key`).
  - Inserts pending approval with `ON CONFLICT (id) DO NOTHING`.
- `approval.resolved`:
  - Updates `status`, `decided_by`, and `decided_at` only if still `pending`.
  - Otherwise acknowledges `204` without overwriting `note` or `decided_at`.

**Decision & queue rules**
- Shared `buildAgentConfig` (`modules/agents/`) includes only non-deprecated `enabled` grants and `ready` knowledge sources.
- Pending queues sort `requested_at DESC, id DESC`; decided queues sort `decided_at DESC, requested_at DESC, id DESC`.
- Left-joins `users` for `decidedBy` (`null` when pending or user deleted).
- Outbound `approvals-client` (`infra/ai-service/`) runs outside DB transactions with `BACKEND_IDENTITY_TOKEN`, `redirect: 'manual'`, and a 15s timeout.
- When `AI_SERVICE_MODE=mock`, `approvals-client` returns a generated UUID `jobId` without network I/O.

## 4. Delivery roadmap

Each slice ships as one independently green PR tested offline on PGlite (`createTestRuntime()`).

### Slice 1 — Provider seam & workspace actions (`feat/actions-catalog`)

- [x] **Done** · **Depends on:** None · **Satisfies:** `AC-1`, `AC-2`, `AC-8 (partial)`

**Scope**
- Locale parser and `LocalizedRecord<T>` (`shared/locale.ts`)
- Extended `ActionCatalogEntry` and shared `deriveActionAvailability` (`modules/actions/`, `modules/agents/`)
- Spec 1A provider & connection seam (`modules/integrations/provider-registry.ts`, `test-runtime.ts`)
- Client Actions routes (`modules/actions/`, `routes.ts`)
- Drizzle migration for localized `approvals.effect_summary` `jsonb` (`api/drizzle/`)
- Client OpenAPI sync (`scripts/generate-openapi.ts`, `docs/api/openapi.client.yaml`)

**Key tests**
- Auth & owner isolation (`401` / `404 workspace`)
- `Accept-Language` parsing (`en`, `ar`, RFC 9110 `q=`, unsupported fallback)
- Connected/invalid/unconnected visibility, unfiltered stats, search, and exact enum filters
- Sparse availability toggle, `409 ACTION_UNAVAILABLE`, and `agents` regression

**Session notes**
- Passed lint, typecheck, format, 20 test files / 160 tests on PGlite, build, `openapi:check`, docs/harness checks, and independent fresh-eyes review.
- Applied `20261209104956_approvals_localized_effect_summary` migration to Supabase.

### Slice 2 — Internal catalog, tool execution & execution history (`feat/tool-execution`)

- [x] **Done** · **Depends on:** Slice 1 · **Satisfies:** `AC-3`, `AC-4`, `AC-5`, `AC-8 (partial)`

**Scope**
- Mount `/internal` behind `authenticateAi` (`app.ts`, `modules/internal/`)
- Internal `GET /internal/catalog` and `POST /internal/workspaces/:workspaceId/tools/call`
- Client workspace & agent execution history routes (`modules/actions/`, `agents.routes.ts`, `routes.ts`)
- Sync `openapi.client.yaml` and `openapi.internal.yaml` (`scripts/generate-openapi.ts`)

**Key tests**
- `401` AI token enforcement and `?full=true|false` catalog output
- Pre-execution `404`/`422` rejection with zero execution rows created
- Side-effecting vs. read-only idempotency (including post-disable write replay), cross-tool `409 CONFLICT`, `401` invalidation, 3-attempt transient backoff, 20s timeout abort, 64 KB `RESULT_TOO_LARGE`, and unpersistable JSONB fallback
- Execution history isolation, newest-first ordering, `status` filter, localization, and payload redaction

**Session notes**
- Passed lint, typecheck, format, 23 test files / 187 tests on PGlite, build, `openapi:check`, docs/harness checks, and two independent fresh-eyes reviews (pre-ship verdict: `pass`).

### Slice 3 — Approvals webhooks, queue & decisions (`feat/approvals`)

- [x] **Done** · **Depends on:** Slice 2 · **Satisfies:** `AC-6`, `AC-7`, `AC-8`

**Scope**
- Shared `buildAgentConfig` helper (`modules/agents/`)
- Outbound `approvals-client` (`http` and `mock` modes under `infra/ai-service/`)
- `approval.required` and `approval.resolved` webhook handlers (`modules/webhooks/`)
- Client approval queue & decision routes (`modules/approvals/`, `routes.ts`)
- OpenAPI sync and living-doc updates (`scripts/generate-openapi.ts`, `docs/`)

**Key tests**
- Webhook idempotency, missing-conversation `204`, and frozen `{ en, ar }` snapshot rendering
- Pending vs. decided queue sorting and live `agent_config` filtering
- Concurrent decision `409 ALREADY_DECIDED` and `502`/`503` rollback to `pending`

**Session notes**
- Passed lint, typecheck, format, 26 test files / 206 tests on PGlite, build, `openapi:check`, docs/harness checks, and independent fresh-eyes review (verdict: `pass`, 4 minor findings resolved).

## 5. Risks, deploy order & rollback

**Risks & mitigations**
- **Spec 1A drift:** `provider-registry.ts` matches the internal hooks in the Integrations & Shopify spec.
- **Double decisions / AI outages:** Atomic `WHERE status = 'pending'` claim + compensating revert on `502`/`503` (unlikely edge case: if Postgres also fails during the compensating revert, the row stays decided without an AI dispatch; defer transactional outbox worker to post-MVP). Relies on `felops-ai` deduplicating repeated `POST .../decision` calls by `approval_id` (tracked in [contract-updates-pending.md](../../ai-service-integration/contract-updates-pending.md)).
- **Stranded `running` rows:** Catch-all finalizer, shared 20s `AbortSignal.timeout`, and `api/scripts/reap-stale-running-executions.sql` for post-crash cleanup.
- **Zod 4 OpenAPI errors:** Ban `.transform()` on exported schemas; gated by `openapi:check`.

**Deploy order**
1. Confirm PR #8's `processed_webhook_events` migration and our `approvals_localized_effect_summary` migration are applied.
2. Confirm `AI_SERVICE_*` and `AI_IDENTITY_TOKEN` exist in Infisical.
3. Deploy slices in order (`Slice 1` → `Slice 2` → `Slice 3`).

**Rollback**
- Slices revert cleanly via `git revert`; the `approvals.effect_summary` `jsonb` migration converts back via `effect_summary->>'en'`.
