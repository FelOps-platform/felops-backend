# Implementation plan: [Short name]

- **Status:** Draft | Planned | In Progress | Awaiting input | Done
- **Created:** YYYY-MM-DD · **Brief:** [optional link to brief.md] · **Issue:** [optional link]

Write for both fast human review and fresh-session agent execution: front-load judgment calls, keep shared rules once near the top, and make each PR slice self-contained with explicit `AC-*` traceability. Use `###` subheadings, compact tables, bold lead-ins, and one idea per bullet — never pack inline pseudo-JSON or backtick clutter into prose.

## 1. Goal, scope & key decisions

1–2 sentences on what changes and why.

- **Out of scope:** [Deferred items]
- **Owning docs:** [living feature, API, contract, or ADR docs — cite them instead of copying full schemas]
- **Code blueprints:** `api/src/modules/workspaces/` or `api/src/modules/auth/`, `api/tests/helpers/test-runtime.ts`

### Key decisions

Summarize non-obvious technical, product, or UI-alignment calls so reviewers can sign off quickly and fresh agents do not re-litigate settled choices:

| Decision | Choice | Why |
| --- | --- | --- |
| [Topic] | [Chosen approach] | [1-line rationale or alignment source] |

## 2. Contracts & pre-deploy prerequisites

### Endpoints

- **Auth:** [State shared auth and tenancy rules once here instead of repeating per row]

| Method & Path | `operationId` | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/v1/...` | `listThings` | `200` paginated list | `401`, `404`, `422` |

### OpenAPI & pre-deploy prerequisites

- **OpenAPI:** `docs/api/openapi.client.yaml` / `docs/api/openapi.internal.yaml` (never rename existing Apidog `operationId`s).
- **Pre-deploy:** [New Infisical env keys (also wire in `api/src/config/env.ts` & `api/tests/helpers/test-runtime.ts`), DB migrations, or external account settings — or "None"].

## 3. Shared invariants

Keep only cross-cutting rules that apply across multiple PRs (put endpoint-specific rules inside each PR slice below):

- **Data & field mapping:** [Tables in `api/src/database/`, zero/required migrations, and non-obvious DB-to-API column mappings or length caps]
- **Tenancy & error details:** [Owner/workspace scoping, `404` `details.resource` values]
- **Redaction:** [Internal or secret fields that must never appear in responses or logs]
- **External I/O & transactions:** [Run outbound calls outside DB transactions; enforce bounded total timeouts]

## 4. PR roadmap

Implement one PR at a time. Each PR must be green on its own, with zero premature scaffolding for later PRs. Keep each slice self-contained and trace it back to `brief.md` acceptance criteria:

### PR 1 — [Short title] (`<branch>`) — Pending | Done

- **Satisfies:** [e.g., `Foundation for AC-1–AC-4` or `AC-1, AC-2`]
- **Delivers:** [Concise summary of deliverables]
- **Reuses / exports:** [Key modules or helpers this PR builds for later PRs, or reuses from earlier PRs]
- **Behavior & edge cases:**
  - [Slice-specific rules, mount paths, atomic SQL, cleanup, or OpenAPI additions]
- **Areas:** `api/src/...`, `docs/...`
- **Test focus:** [PGlite (`createTestRuntime()` + `runtime.reset()`) and unit scenarios proving the linked `AC-*` items]

### PR 2 — [Short title] (`<branch>`) — Pending

- **Satisfies:** [`AC-...`]
- **Delivers:** [Concise summary]
- **Reuses:** [Helpers/modules from earlier PRs]
- **Behavior & edge cases:**
  - [Slice-specific rules and edge cases]
- **Areas:** `api/src/...`
- **Test focus:** [Key scenarios proving the linked `AC-*` items]

## 5. Verification, risks & rollback

- **Checks:** Standard suite in `AGENTS.md` (lint, format, typecheck, build, test, `openapi:check`, docs/harness checks) plus a fresh-eyes `reviewer` pass per PR.
- **Risks & mitigations:**
  - **[Risk]:** [Mitigation]
- **Rollback:** [How to revert safely]

### Completion evidence

- **PR 1 (`<branch>`):** Record verification outcomes and review status once complete. Update specs/plan in the same PR if behavior changes; mark `Done` only when all `AC-*` items and checks pass.
