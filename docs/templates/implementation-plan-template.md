<!-- Strip all template comments when filling out a real plan. Omit sections/subsections that do not apply (e.g. Endpoints or DB sections on non-API refactors), except Pre-deploy (write "None" when nothing is needed). -->

# Implementation plan: [Short name]

- **Status:** Draft | Planned | In Progress | Awaiting input | Done
- **Created:** YYYY-MM-DD · **Brief:** [optional link to brief.md] · **Issue:** [optional link]

<!-- Write for fast human review and fresh-session agent execution: front-load judgment calls, keep durable design separate from volatile delivery slices, and trace every slice to brief.md ACs. Use ### subheadings, compact tables, bold lead-ins, and one idea per bullet — avoid inline pseudo-JSON and backtick clutter. -->

## 1. Goal & key decisions

<!-- 1–2 sentences on what changes and why. Product non-goals live in brief.md. -->

[Goal summary.]

- **Owning docs:** [Living feature, API, contract, or ADR docs — cite them instead of copying full schemas.]
- **Code blueprints:** [1–3 closest existing module/infra/test files to mirror, e.g. `api/src/modules/workspaces/`, `api/src/modules/auth/`, `api/tests/helpers/test-runtime.ts`.]
<!-- Optional: list only external assumptions that cannot be verified locally in code (e.g. third-party account settings, upstream service behavior). Omit if none. -->
- **External assumptions:** [External dependency or setting to confirm before deploy, or omit.]

### Key decisions

<!-- Summarize non-obvious technical, trade-off, and UI-alignment calls so reviewers can sign off quickly and fresh agents do not overturn settled choices. -->

| Decision | Choice | Why |
| --- | --- | --- |
| [Topic] | [Chosen approach] | [1-line rationale or alignment source] |

## 2. Contracts & pre-deploy prerequisites

### Endpoints

<!-- Omit this subsection for non-API/refactor work. State shared auth, ownership, and mount boundaries once here instead of repeating per row. -->

- **Auth & mount:** [Shared auth/tenancy rule and mount boundary, e.g. `/api/v1/...` or `/webhooks/...`.]

| Method & Path | `operationId` | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/v1/...` | `listThings` | `200` paginated list | `401`, `404`, `422` |

### New payload & error contracts

<!-- Include ONLY for brand-new fields, validation bounds, or error detail shapes not yet specified in docs/api/openapi.*.yaml or api-design-outline.md. Omit when owning docs already define the full schemas. -->

| Endpoint / Event | Input fields & bounds | Response / Error details |
| --- | --- | --- |
| `POST /api/v1/...` | [Required/optional fields and limits] | [Key response fields or custom error codes/details] |

### Dependencies, OpenAPI & pre-deploy

- **New packages:** [Packages added, or "None".]
- **OpenAPI:** `docs/api/openapi.client.yaml` / `docs/api/openapi.internal.yaml` (never rename existing Apidog `operationId`s; write "N/A" if unchanged).
- **Pre-deploy:** [New Infisical env keys (also wire in `api/src/config/env.ts` & `api/tests/helpers/test-runtime.ts`), DB migrations, or external account settings — or "None".]

## 3. Technical design & invariants

<!-- Keep durable design organized by concern or workflow — independent of PR boundaries. Omit or replace inapplicable subsections for non-API/refactor work. -->

### Data, tenancy & storage

- **Schema & field mapping:** [Tables in `api/src/database/`, migrations if any, non-obvious DB-to-API column mappings, and length caps.]
- **Tenancy & `404` details:** [Workspace/owner scoping and `details.resource` values.]
- **Redaction & transactions:** [Fields never logged/returned; keep outbound I/O outside DB transactions.]

### [Core workflow or subsystem]

- **[Flow / rule]:** [Exact query/sort rules, atomic SQL, validation/SSRF bounds, compensating cleanup, idempotency, or mock wiring.]

## 4. Delivery roadmap

<!-- Prefer small, vertical, independently green slices with zero premature scaffolding for later slices.
Handoff protocol: use Pending | In Progress | Done (#PR) and mark partial AC coverage as AC-1 (partial) vs AC-1. Before ending a session, update the active slice status (and top-level Status if changed) and add a brief **Session notes:** bullet under that slice only for verification evidence or deviations from this plan.
Standard checks and fresh-eyes review follow AGENTS.md; integration tests run offline on PGlite via createTestRuntime() + runtime.reset() with mocked external boundaries. -->

### Slice 1 — [Short title] (`<branch>`)

- [ ] **Pending** · **Depends on:** None · **Satisfies:** `AC-1 (partial)`, `AC-2`
- **Scope:** [Concise deliverables.]
- **Exports / reuses:** [Helpers created for or reused from other slices — omit if none.]
- **Areas:** [Plain module/folder names and key existing entrypoints.]
- **Key tests:** [Targeted scenarios proving the linked `AC-*` items.]

### Slice 2 — [Short title] (`<branch>`)

- [ ] **Pending** · **Depends on:** Slice 1 · **Satisfies:** `AC-1`, `AC-3`
- **Scope:** [Concise deliverables.]
- **Areas:** [Plain module/folder names and key existing entrypoints.]
- **Key tests:** [Targeted scenarios proving the linked `AC-*` items.]

## 5. Risks, deploy order & rollback

- **Risks & mitigations:**
  - **[Risk]:** [Mitigation.]
- **Deploy order:** [Sequence for Infisical secrets, DB migrations, external settings, and code deploy — or "Standard deploy (no pre-deploy steps)".]
- **Rollback:** [Whether rollback is a clean `git revert` or requires a forward-fix / migration handling.]
