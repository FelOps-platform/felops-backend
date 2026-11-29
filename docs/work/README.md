# Work documentation

Keep substantial work together in one feature-scoped folder:

```text
docs/work/<issue-id-or-short-slug>/
  brief.md     plain-language product spec and acceptance criteria (what & why)
  plan.md      key decisions, contracts, invariants, and self-contained PR slices (how)
  qa.md        optional evidence and follow-up notes
```

Use an issue identifier when the user supplies one; otherwise choose a short descriptive slug. Do not require a tracker issue when none exists.

## Spec-driven principles

- **Spec-anchored, not spec sprawl:** `docs/features/`, `docs/api/`, `docs/database/`, and `docs/ai-service-integration/` are the living system specs; `AGENTS.md` and `docs/standards/` hold shared global rules. Each `docs/work/<slug>/` folder is a lean change record for one unit of work—self-contained PR slices in `plan.md` replace a separate `tasks.md` file.
- **When to create:** Create a work folder for feature-sized, multi-file, or risky changes. Skip it for routine, low-risk edits.
- **Two docs, two audiences:**
  - `brief.md` is the **human product contract**—plain-language goal, non-goals, expected flows, and numbered, testable acceptance criteria (`AC-1`, `AC-2`, …) matching every flow. Keep HTTP status tables, DB columns, and code internals out of it.
  - `plan.md` is the **decision record and fresh-agent blueprint**—front-load judgment calls in a `Key decisions` table, state shared contracts and cross-cutting invariants once near the top, and make each PR slice self-contained (deliverables, `Satisfies: AC-*` traceability, edge cases, reused exports/areas, and test focus in one block).
- **Guard against drift:** Treat specs like production code. If behavior, scope, or contracts change during implementation, update `brief.md`, `plan.md`, and affected living docs in the same PR rather than patching code silently.
- **Enforce through coupling:** Tie acceptance criteria and contracts to automated gates (PGlite tests, `openapi:check`, doc/harness checks) so divergence fails CI rather than relying on manual memory.
- **Human reviewability ceiling:** If a brief or plan grows too large to read carefully without skimming, split the feature into smaller, independently deliverable slices.
- **Readable Markdown:** Use `###` subheadings, compact non-wrapping tables, bold lead-ins, and one idea per bullet. Avoid dense semicolon-packed paragraphs, inline pseudo-JSON in prose, backtick clutter, speculative filename walls, pre-scripted commit titles, and repeated `AGENTS.md` check tables.
- **Lifecycle & authorization:** Keep `brief.md`, `plan.md`, and optional `qa.md` together (no per-type folders or archives; ADRs stay in `docs/adr/`). Track status as `Draft → Planned → In Progress → Done` (`Awaiting input` when blocked). Mark `Done` once acceptance criteria and checks pass, and update `docs/project-context.md` when verified technical state changes. Ask only about material unresolved decisions or actions `AGENTS.md` reserves for explicit authorization.
