# Documentation Conventions

This page defines the structure and shared conventions for the repository docs.

## Shared conventions

| Concern | Rule |
|---|---|
| Naming | Client API JSON uses camelCase; AI Service contract payloads follow the contract. Database tables, columns, URL paths, and enums use snake_case. HTTP methods stay uppercase. |
| Payloads | The [API outline](../api/api-design-outline.md) holds the shared structure, formatting, and error rules. Detailed payloads will live in generated OpenAPI docs. |
| Schema | Tables and enums live in [schema.dbml](../database/schema.dbml). |
| Errors | Feature pages list workflow-specific errors. Generic `400 MALFORMED_REQUEST`, `401`, `403`, `429`, and `500` live in the API outline. |
| Repetition | Link to the owning section instead of repeating payload fields or shared rules. |
| Diagrams | Use Mermaid for state and cross-service sequences. |
| Labels | UI state labels use title case (`Ready`, `Processing`, `Failed`; `Enabled`, `Disabled`, `Unavailable`). API enum values use lowercase snake_case (`ready`, `processing`, `failed`). Say which form a field uses when both appear. |

## Workflows

Feature pages use flat workflow sections. Do not group them under Read, Mutation, or Lifecycle headings.

Each workflow uses:

| Field | Required | Purpose |
|---|---|---|
| `Where` | Yes | System area, not a specific control. |
| `Flow` | Yes | Numbered sequence, including each endpoint call where it happens. |
| `Errors` | When applicable | Workflow-specific errors only. |
| `Rules` | Optional | Cross-cutting behavior. |

Put client, Backend, and AI Service endpoint calls in the flow step that invokes them. Do not add separate `Endpoint` or `AI handoff` fields. Do not add a separate `Outcome` field; put a meaningful final state in the last flow step when it matters. Describe behavior between the frontend, Backend, and AI Service. Do not name buttons or other specific controls; use the component as the actor.

Use one `###` heading per workflow. Prefer 4 to 8 workflows per feature page. A workflow may describe a read, a mutation, or a background handoff; its behavior is clear from the heading and content.

## Page structure

1. Short feature introduction.
2. `## 1. Workflows`
3. A behavior, execution, or state section when useful.
4. `## N. Future work`
5. `## N. Decisions`

## Readability & formatting

Optimize Markdown for **fast human review and vertical scanning**, not minimal line count. Vertical whitespace is free; horizontal crowding is tiring to read.

- **Lead with the point (progressive disclosure):** Open with a 1–2 sentence goal and key decisions; keep reference links, blueprints, and deep mechanics below them.
- **One idea per line:** Never pack multiple deliverables, test cases, fields, routes, or rules into one comma-, slash-, or `+`-separated line or table cell.
- **Tables or bullets for 3+ identifiers:** Never string 3+ long camelCase/snake_case function, type, or field names onto one prose line—use a 2-column `Export | Purpose` table or one-per-line bullets.
- **Plain product language in briefs:** Keep `brief.md` in plain user-facing language; leave exact parameter names, file paths, and types in `plan.md`, `schema.dbml`, or OpenAPI.
- **No semicolon chains or stacked parentheticals:** If a bullet, AC, or table cell needs `;` or more than one `(...)` clause, split it into short bullets.
- **Labels above flat lists (no 1-child nesting):** Write a bold label (`**Scope**`, `**Key tests**`) or `####` heading above flat bullets instead of `- **Topic:** a, b, c` or a bullet with one indented child.
- **Use structured blocks for data and flows:** Put payload shapes and deltas in fenced `jsonc`/`diff` blocks, multi-step/state flows in Mermaid diagrams, and branching matrices in compact tables (short scannable cells).
- **Say it once and cut noise:** Link to OpenAPI or `schema.dbml` instead of repeating field lists, omit redundant `Areas:` dumps when deliverables already name their modules, and avoid opaque internal IDs (e.g. raw design-node hashes) in prose.

## Validation

Run `bash bin/check-backend-docs.sh` after editing these docs. It checks links, fences, flat workflow shape, the API outline, schema invariants, README presence, and stale structure assumptions. See [docs/README.md](../README.md) for the directory map.
