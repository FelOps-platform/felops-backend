# Pending AI Service Contract Updates

> **Purpose:** [ai-service-contract.md](ai-service-contract.md) is a protected cross-service contract shared with `FelOps-platform/felops-ai` and must not be edited directly without cross-team sign-off.
>
> This file tracks **Backend-side contract deltas** to send to the AI Service team. Fresh-context agents working on `/internal/*` or `/webhooks/ai` must read this file alongside [ai-service-contract.md](ai-service-contract.md) and implement the deltas below. Remove an entry once it is merged into `ai-service-contract.md`.

---

## 1. Drop summary templates from `/internal/catalog` & make `effect_summary` optional on `approval.required`

- **Status:** Pending AI team review (adopted by Backend in [ADR-0012](../adr/ADR-0012-backend-localized-catalog-metadata.md))
- **Affected sections:** §5.1, §7, §9, §12 of [ai-service-contract.md](ai-service-contract.md)

### Why

- **Backend owns localized approval summaries:** Each action defines `en` and `ar` approval summary templates in `ActionCatalogEntry.translations`. On `approval.required`, Backend renders and freezes a `{ en, ar }` JSONB snapshot in `approvals.effect_summary`, so the AI Service does not need to store or render templates.
- **`result_summary` is Post-MVP:** `tool.completed` is already deferred past MVP (§14), and Backend neither stores nor displays `result_summary`.

### Requested changes

#### §7 Catalog (`GET /internal/catalog`)

Remove the two summary template fields from each tool object:

```diff
 {
   "tool_key": "shopify__refund_order",
   "integration_key": "shopify",
   "description": "Issue a refund for a paid Shopify order.",
   "input_schema": { ... },
   "side_effect": "side-effecting",
-  "result_summary_template": "...",
-  "effect_summary_template": "...",
   "version": 1,
   "deprecated": false
 }
```

#### §5.1 & §9 (`approval.required` webhook)

- Make `data.effect_summary` **optional** (may be omitted).
- Backend renders `{ en, ar }` from its catalog using `tool_key` + `params`, falling back to `data.effect_summary` (or raw `tool_key`) only if the tool was removed from the catalog.

#### §12 (Resume compatibility check)

Replace the `effect_summary` string comparison with structural checks on the paused tool:

- `catalog_version` & tool `version`
- `deprecated` flag
- `side_effect` class
- `input_schema` compatibility against saved `params`

### Backend implementation note

- **Slice 2 (`GET /internal/catalog`):** Return the 7 fields shown above (no summary templates).
- **Slice 3 (`POST /webhooks/ai` — `approval.required`):** Accept optional `data.effect_summary` and persist the frozen `{ en, ar }` snapshot rendered from `ActionCatalogEntry.translations[locale].effectSummaryTemplate` + `params`.

---

## 2. Explicit `approval_id` idempotency on `POST /workspaces/{workspace_id}/approvals/{approval_id}/decision`

- **Status:** Pending AI team sign-off
- **Affected sections:** §5.2 of [ai-service-contract.md](ai-service-contract.md)

### Why

If `felops-ai` accepts an approval decision and starts resuming the run, but the `202 { job_id }` response drops or exceeds the Backend's 15s timeout, the Backend reverts the approval back to `pending` and returns `503` so the user can retry. Without idempotency on `approval_id`, a user retry could trigger a second resume job.

### Requested change

Document explicitly in §5.2 that `POST /workspaces/{workspace_id}/approvals/{approval_id}/decision` is idempotent by `approval_id`: if a decision for that `approval_id` was already accepted, return `202` with the existing `job_id` without starting a duplicate resume job.
