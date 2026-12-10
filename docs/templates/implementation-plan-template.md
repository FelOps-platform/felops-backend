<!-- Strip all template comments when filling out a real plan. Omit sections/subsections that do not apply (e.g. Endpoints or DB sections on non-API refactors), except Pre-deploy (write "None" when nothing is needed). -->

# Implementation plan: [Short name]

- **Status:** Draft | Planned | In Progress | Awaiting input | Done
- **Created:** YYYY-MM-DD
- **Brief:** [optional link to brief.md]
- **Issue:** [optional link]

<!-- Follow docs/standards/document-conventions.md (## Readability & formatting): lead with goal and decisions, one idea per line, no semicolon chains or stacked parentheticals, no 1-child nested bullets, fenced jsonc/diff blocks for payloads, Mermaid diagrams for flows. -->

## 1. Goal & key decisions

<!-- 1–2 sentences on what changes and why. Product non-goals live in brief.md. -->

[Goal summary.]

### Key decisions

<!-- Front-load non-obvious technical, trade-off, and UI-alignment calls so reviewers can sign off fast and fresh agents do not overturn settled choices. Keep cells short and scannable. -->

| Decision | Choice | Why |
| --- | --- | --- |
| [Topic] | [Chosen approach] | [Short rationale or source] |

### Context & blueprints

**Owning docs**
- [Living feature, API, contract, or ADR docs — cite them instead of copying schemas.]

**Code blueprints**
- [1–3 closest existing module, infra, or test files to mirror.]

<!-- Optional: list only external assumptions that cannot be verified locally in code. Omit if none. -->
**External assumptions**
- [External dependency or setting to confirm before deploy.]

## 2. Contracts & pre-deploy prerequisites

### Endpoints

<!-- Omit this subsection for non-API/refactor work. State shared auth, ownership, and mount boundaries once in this table instead of repeating per route. -->

| Surface | Auth | Mount point |
| --- | --- | --- |
| `/api/v1/workspaces/:workspaceId/*` | Bearer `authenticate` + `assertOwnedWorkspace` | `api/src/routes.ts` |

| Slice | Method & Path | `operationId` | Success | Key errors |
| --- | --- | --- | --- | --- |
| 1 | `GET /api/v1/...` | `listThings` | `200` paginated list | `401`, `404`, `422` |

### New payload shapes

<!-- Include ONLY for brand-new shapes not yet in docs/api/openapi.*.yaml or api-design-outline.md. Use fenced jsonc blocks (never crammed table cells). Omit when owning docs already define the full schemas. -->

```jsonc
// POST /api/v1/... -> 201
{
  "id": 1
}
```

### Dependencies, OpenAPI & pre-deploy

**New packages**
- None (or list one per bullet).

**OpenAPI**
- `docs/api/openapi.client.yaml` / `docs/api/openapi.internal.yaml` (keep existing `operationId`s unchanged; write "N/A" if unchanged).

**Pre-deploy**
- None (or list new Infisical env keys, DB migrations, or external settings as bullets).

## 3. Technical design & invariants

<!-- Keep durable design organized by concern or workflow — independent of PR boundaries. State each rule once here; do not repeat it in Section 4. Use Mermaid sequenceDiagram or stateDiagram-v2 for multi-service, async, retry, or rollback flows, and compact lookup tables for branching state/error matrices. -->

### Data, tenancy & storage

- **Schema & mapping:** [Tables in `api/src/database/`, migrations if any, and non-obvious DB-to-API mappings.]
- **Tenancy & `404` details:** [Workspace/owner scoping and `details.resource` values.]
- **Redaction & transactions:** [Fields never logged/returned; keep outbound I/O outside DB transactions.]

### [Core workflow or subsystem]

- **[Rule]:** [One clear invariant per bullet.]

## 4. Delivery roadmap

<!-- Prefer small, vertical, independently green slices with zero premature scaffolding for later slices.
Handoff protocol: use Pending | In Progress | Done (#PR) and mark partial AC coverage as AC-1 (partial) vs AC-1. Before ending a session, update the active slice status (and top-level Status if changed) and add a brief **Session notes** list under that slice only for verification evidence or deviations. -->

### Slice 1 — [Short title] (`<branch>`)

- [ ] **Pending** · **Depends on:** None · **Satisfies:** `AC-1 (partial)`, `AC-2`

**Scope**
- [Deliverable 1 (`modules/<area>/`)]
- [Deliverable 2 (`modules/<area>/`)]

**Key tests**
- [Targeted scenario 1]
- [Targeted scenario 2]

### Slice 2 — [Short title] (`<branch>`)

- [ ] **Pending** · **Depends on:** Slice 1 · **Satisfies:** `AC-1`, `AC-3`

**Scope**
- [Deliverable 1 (`modules/<area>/`)]
- [Deliverable 2 (`modules/<area>/`)]

**Key tests**
- [Targeted scenario 1]
- [Targeted scenario 2]

## 5. Risks, deploy order & rollback

**Risks & mitigations**
- **[Risk]:** [Mitigation.]

**Deploy order**
- [Ordered steps for Infisical secrets, DB migrations, external settings, and code deploy — or "Standard deploy (no pre-deploy steps)".]

**Rollback**
- [Whether rollback is a clean `git revert` or requires a forward-fix / migration handling.]
