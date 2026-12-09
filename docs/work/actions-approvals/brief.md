# Feature brief: Actions & Approvals

- **Status:** Done
- **Created:** 2026-12-07
- **Plan:** [plan.md](plan.md)
- **Issue:** [Notion — Actions & Approvals](https://app.notion.com/p/Actions-Approvals-42315d65fe7c811c9950da7097f07ec7)

## Context & goal

Workspace owners can configure agents and per-agent approval toggles, but cannot yet browse or toggle workspace actions, audit executions, or decide pending approvals. The AI Service also needs Backend endpoints to pull the tool catalog, execute tools, and deliver approval events.

All required database tables exist (with one migration changing `approvals.effect_summary` to `jsonb` for localized `{ en, ar }` approval snapshots). This work delivers workspace action controls, Backend-owned tool execution, execution history, approval workflows, and the internal provider seam for Spec 1A (Integrations & Shopify).

**Product constraints**
- Approval requirements stay per agent action grant (matching the implemented Agents API).
- Post-approval execution runs asynchronously through the AI Service (`decision` → AI Service → `tools/call`).
- Catalog metadata follows [ADR-0012](../../adr/ADR-0012-backend-localized-catalog-metadata.md): canonical brand names, localized per-item action text via `Accept-Language` (`en` fallback), and frontend-localized static enums—strictly separate from LLM descriptions.

## Non-goals

- OAuth flows, encrypted token storage/refresh, and Shopify API handlers (owned by Spec 1A).
- Workspace-wide approval overrides or approval expiration timers.
- Custom HTTP actions.
- Storing `message.final` messages or client conversation/channel APIs.
- Role-based approval permissions beyond workspace ownership.

## User flows

1. **Browse actions:** Owner views workspace availability counts and filters connected integration actions.
2. **Toggle availability:** Owner enables or disables an action on a healthy connection without losing agent grants.
3. **Execute a tool:** AI Service pulls the catalog and invokes a tool; Backend validates, retries transient errors, and logs the execution.
4. **Approve or reject:** AI Service pauses with an approval webhook; owner decides on the Agent page and Backend resumes the AI Service.
5. **Audit history:** Owner inspects approval history per agent and execution history per workspace or agent.

## Acceptance criteria

- [x] **AC-1 — Browse & isolation**
  - List, search (localized text and keys), filter (integration, category, availability, side effect), and inspect actions for connected and invalid integrations (excluding never-connected ones).
  - Return unfiltered workspace stats, localized display fields (`Accept-Language` with `en` fallback), and sorted assigned agents.
  - Non-owners receive `404`; LLM descriptions are never returned.
- [x] **AC-2 — Availability toggles**
  - Owners can disable and re-enable actions on healthy connections via sparse overrides without losing agent grants.
  - Toggling on an invalid connection fails with `409 ACTION_UNAVAILABLE`; unknown or unconnected actions return `404`.
- [x] **AC-3 — Catalog pull**
  - Authenticated AI Service calls retrieve `catalog_version` and tool definitions (input schemas, side-effect classes, versions, and deprecation flags; no summary templates).
  - Unauthenticated calls return `401`.
- [x] **AC-4 — Tool execution**
  - Pre-execution checks verify tenancy, tool schema, agent grant, and workspace availability before creating a row; connection health is evaluated after claiming the row so missing or invalid connections record `failed` (`integration_not_connected`).
  - Side-effecting calls deduplicate across all states; read-only calls deduplicate only while `running`.
  - Auth failures (`401`) mark the connection invalid without retry.
  - Transient errors retry up to 3 total attempts (2 retries) within a 20s total timeout.
  - Every run reaches a terminal state.
- [x] **AC-5 — Execution history**
  - Owners can browse newest-first paginated workspace and agent execution lists filtered by `status`.
  - Raw `toolArguments` and `result` payloads are never exposed.
- [x] **AC-6 — Approval webhooks & queue**
  - `approval.required` creates pending approvals idempotently with zero executions and freezes `{ en, ar }` `effect_summary` snapshots.
  - `approval.resolved` reconciles pending rows safely without overwriting user decisions.
  - Agent approval lists expose newest-first pending and decided queues.
- [x] **AC-7 — Approval decisions**
  - Owners can approve or reject pending approvals; concurrent or repeat decisions fail with `409 ALREADY_DECIDED`.
  - Accepted decisions forward live `agent_config` to the AI Service and return `202` with the updated approval.
  - AI Service `502`/`503` failures revert the approval back to `pending`.
- [x] **AC-8 — Contract sync**
  - Client and internal OpenAPI specs match every implemented endpoint and error code.

## References

- Features: [Actions](../../features/actions.md), [Approvals](../../features/approvals.md), [Agents](../../features/agents.md)
- Contracts & schema: [API design outline](../../api/api-design-outline.md), [AI Service contract](../../ai-service-integration/ai-service-contract.md), [Pending contract updates](../../ai-service-integration/contract-updates-pending.md), [Database schema](../../database/schema.dbml)
- ADRs: [ADR-0004](../../adr/ADR-0004-backend-owned-tool-execution.md), [ADR-0005](../../adr/ADR-0005-async-ai-service-v3.md), [ADR-0006](../../adr/ADR-0006-code-backed-catalogs.md), [ADR-0009](../../adr/ADR-0009-workspace-action-availability.md), [ADR-0012](../../adr/ADR-0012-backend-localized-catalog-metadata.md)

## Open decisions

None — all product and technical decisions are settled in [plan.md](plan.md).
