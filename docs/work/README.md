# Work documentation

Keep substantial work together in one folder:

```text
docs/work/<issue-id-or-short-slug>/
  brief.md     plain-language product brief and acceptance criteria
  plan.md      key decisions, contracts, invariants, and self-contained PR slices
  qa.md        optional evidence and follow-up notes
```

Use an issue identifier when the user supplies one; otherwise choose a short descriptive slug. Do not require a tracker issue when none exists.

## Rules

- **When to create:** Use work docs for feature-sized, multi-file, or risky changes. Skip them for routine, low-risk edits.
- **Keep together:** Keep the brief, plan, and evidence in one feature folder. Do not create per-type folders, generic notes folders, or archives.
- **Two docs, two audiences:**
  - `brief.md` is the **human product contract** — what and why in plain language, expected flows, and outcome-based acceptance criteria matching every flow. Keep HTTP status tables, DB columns, and code internals out of it.
  - `plan.md` is the **decision record and fresh-agent blueprint** — front-load judgment calls in a Key decisions table, keep shared contracts and cross-cutting invariants once near the top, and make each PR slice self-contained (deliverables, slice-specific edge cases, reused helpers/areas, and test focus in one place so neither reviewers nor agents cross-reference four sections).
- **Readable Markdown:** Use `###` subheadings, compact non-wrapping tables, bold lead-ins, and one idea per bullet. Avoid dense semicolon-packed paragraphs, inline pseudo-JSON inside prose, excessive backticks on one line, exhaustive speculative filename walls, pre-scripted commit titles, and repeated `AGENTS.md` check tables.
- **Lifecycle:** Use `Draft → Planned → In Progress → Done` (record a blocking decision as `Awaiting input`). ADRs stay in `docs/adr/`. Mark `Done` after acceptance criteria and verification pass, and update `docs/project-context.md` when verified technical state changes.
- **Authorization:** A plan organizes already authorized work. Ask only about material unresolved decisions or actions `AGENTS.md` reserves for explicit authorization.
