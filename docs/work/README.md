# Work documentation

Keep substantial work together in one feature-scoped folder:

```text
docs/work/<issue-id-or-short-slug>/
  brief.md     plain-language product spec and acceptance criteria (what & why)
  plan.md      key decisions, contracts, durable design, and delivery roadmap (how)
  qa.md        optional evidence and follow-up notes
```

Use an issue identifier when the user supplies one; otherwise choose a short descriptive slug. Do not require a tracker issue when none exists.

## Spec-driven principles

- **Spec-anchored, not spec sprawl:** `docs/features/`, `docs/api/`, `docs/database/`, and `docs/ai-service-integration/` are the living system specs; `AGENTS.md` and `docs/standards/` hold shared global rules. Each `docs/work/<slug>/` folder is a lean 2-file change record—a thin `Delivery roadmap` in `plan.md` replaces a separate `tasks.md`.
- **When to create:** Create a work folder for feature-sized, multi-file, or risky changes. Skip it for routine, low-risk edits.
- **Separate product intent, durable design, and delivery:**
  - `brief.md` is the **human product contract**—goal, optional product constraints, non-goals (owned here only), short happy-path `User flows`, and numbered verifiable `Acceptance criteria` (`AC-1`, `AC-2`, …) covering authz, isolation, boundaries, and recovery. No HTTP tables, DB columns, or code internals.
  - `plan.md` separates **durable technical design** (front-loaded `Key decisions`, contracts/pre-deploy, optional new-schema table when not yet in owning docs, and slice-agnostic `Technical design & invariants`) from a **thin, checkable `Delivery roadmap`** (`Slice 1`, `Slice 2`, … preferring vertical slices with explicit `Depends on`, `Satisfies: AC-*` including partial markers, plain module areas, and key tests).
- **Session handoff:** Before ending a session on a multi-slice plan, update the active slice status (`Pending` | `In Progress` | `Done (#PR)`), update top-level `Status` if changed, and add a brief `Session notes:` bullet under that slice only for verification evidence or plan deviations.
- **Omit inapplicable boilerplate:** Strip template HTML comments when filling out a real doc, and omit sections that do not apply (except `Open decisions` and `Pre-deploy`, where `None` confirms nothing is pending).
- **Guard against drift:** Treat specs like production code. If behavior, scope, or contracts change during implementation, update `brief.md`, `plan.md`, and affected living docs in the same PR rather than patching code silently.
- **Enforce through coupling:** Tie acceptance criteria and contracts to automated gates (PGlite tests, `openapi:check`, doc/harness checks) so divergence fails CI rather than relying on manual memory.
- **Human reviewability ceiling:** If a brief or plan grows too large to read carefully without skimming, split the feature into smaller, independently deliverable slices.
- **Readable Markdown:** Use `###` subheadings, short 1–2 line bullets (one idea each), compact non-wrapping tables, Mermaid diagrams (`sequenceDiagram`/`stateDiagram-v2`) for multi-service or retry/rollback flows, and small lookup tables for state or error matrices. Cite living contract docs instead of copying schemas, and avoid semicolon-packed prose, inline pseudo-JSON in tables or text, backtick clutter, speculative filename walls, and pre-scripted commit titles.
- **Lifecycle & authorization:** Keep `brief.md`, `plan.md`, and optional `qa.md` together (no per-type folders or archives; ADRs stay in `docs/adr/`). Track status as `Draft → Planned → In Progress → Done` (`Awaiting input` when blocked). Mark `Done` once acceptance criteria and checks pass, and update `docs/project-context.md` when verified technical state changes. Ask only about material unresolved decisions or actions `AGENTS.md` reserves for explicit authorization.
