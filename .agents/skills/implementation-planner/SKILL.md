---
name: implementation-planner
description: "Use for feature-sized or risky work that needs a written plan: create docs/work/<slug>/plan.md from the plan template, alongside the brief."
---

# Implementation Planner

Write `docs/work/<issue-id-or-short-slug>/plan.md` from
[`docs/templates/implementation-plan-template.md`](../../../docs/templates/implementation-plan-template.md),
next to `brief.md`. Make the plan mechanical and self-contained for a fresh-context or smaller agent:

- Cite the live golden blueprint (`api/src/modules/workspaces/` or `api/src/modules/auth/`) and `docs/standards/engineering-conventions.md` instead of abstract prose.
- Record any alignment gaps across backend docs, tickets, and UI designs explicitly so conflicts are resolved before implementation.
- Specify exact HTTP/webhook contracts (method, path, auth, Zod request shape, response envelope, error codes) and exact file paths to create or modify.
- Spell out database/transaction invariants, duplicate/concurrent request handling, partial-failure compensating cleanup, out-of-order async event behavior, and bounded total timeouts for outbound I/O explicitly.
- List any pre-deploy prerequisites (new Infisical env keys, migrations, or external account settings) and verify installed package/SDK APIs before locking design choices.
- Slice large features into small, reviewable PRs and atomic commit slices (each green on its own, with zero unused hooks or scaffolding for later PRs).
- List exact high-signal PGlite test cases (`createTestRuntime()`), `api/scripts/generate-openapi.ts` updates (preserving stable Apidog `operationId`s), verification commands, risks, mitigations, and rollback without inventing stack or requirements.
