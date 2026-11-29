---
name: implementation-planner
description: "Use for feature-sized or risky work that needs a written plan: create docs/work/<slug>/plan.md from the plan template, alongside the brief."
---

# Implementation Planner

Write `docs/work/<issue-id-or-short-slug>/plan.md` from
[`docs/templates/implementation-plan-template.md`](../../../docs/templates/implementation-plan-template.md),
next to a crisp, plain-language `brief.md` ([`feature-template.md`](../../../docs/templates/feature-template.md)).

Apply these principles so human reviewers can approve fast and fresh-context agents can implement cleanly without guessing:

1. **Split by audience:** Keep `brief.md` product-focused and plain-language (matching each expected flow to an observable acceptance criterion, omitting generic process boilerplate). Put technical choices, contracts, and invariants in `plan.md`.
2. **Front-load judgment calls:** Put non-obvious technical, trade-off, and UI/ticket/doc alignment decisions in a compact `Key decisions` table at the top of `plan.md` so humans can review them immediately and fresh agents do not overturn settled choices.
3. **Organize slice-first:** State shared contracts (endpoint table, `operationId`s, OpenAPI, pre-deploy prerequisites) and cross-cutting invariants once near the top, then make each `PR` slice self-contained (deliverables, reused/exported helpers, slice-specific edge cases, affected areas, and test focus together) so nobody cross-references four sections to build or review one PR.
4. **Call out traps and exact exports, not boilerplate:** Spell out non-obvious DB-to-API column mappings, column length caps, route mount boundaries (e.g., outside `/api/v1`), error `details` shapes, duplicate/concurrent guards, compensating cleanup, out-of-order async handling, bounded timeouts, and existing helpers to reuse. Cite owning docs and golden blueprints (`api/src/modules/workspaces/`, `api/src/modules/auth/`) instead of repeating full DTO schemas, conventions, or `AGENTS.md` check tables.
5. **Write clean Markdown:** Use bulleted metadata headers, `###` subheadings, compact non-wrapping tables, bold lead-ins, and one idea per bullet. Avoid dense semicolon-packed paragraphs, inline pseudo-JSON in prose, and backtick clutter on a single line.
6. **Verify and scope honestly:** Verify installed SDK/library APIs before locking designs, slice large work into small independently green PRs with zero premature scaffolding for later PRs, and avoid speculative filename walls or pre-scripted commit titles.
