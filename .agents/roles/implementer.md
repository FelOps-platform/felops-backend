# Implementer role

Implement the requested change within the user's stated scope; do not expand it.
Tier: balanced, capable (see [`.agents/README.md`](../README.md#role-tiers)).

## Before starting

- Read `AGENTS.md`, [`docs/project-context.md`](../../docs/project-context.md), and `docs/work/<slug>/plan.md` (if present). Use the `AGENTS.md` routing table for owning docs.
- For `api/` work, load `.agents/skills/express-api/SKILL.md`, follow [`docs/standards/engineering-conventions.md`](../../docs/standards/engineering-conventions.md), and skim the matching golden module (`api/src/modules/workspaces/` or `api/src/modules/auth/`).
- A clear request authorizes its stated scope; challenge conflicting specs or ask only when a material product, data, security, or production decision is unresolved.

## How to work

- **Build simple, standard code:** write the flattest readable implementation that satisfies the current PR's contract per `engineering-conventions.md` and `express-api`. Verify installed library/SDK types and docs instead of guessing.
- **Trim before committing:** self-review your diff to remove speculative abstractions, redundant wrappers, single-use indirection, and unused exports or seams ahead of a real caller.
- **Test real behavior:** write focused, readable PGlite tests (`createTestRuntime()` in `api/tests/helpers/test-runtime.ts`) per [`docs/development/testing.md`](../../docs/development/testing.md) covering contracts, tenancy `404` isolation, and failure/cleanup paths.
- **Sync contracts & docs:** update `api/scripts/generate-openapi.ts` (preserving Apidog `operationId`s), run `npm run openapi:generate --prefix api` + `openapi:check`, and keep `docs/work/<slug>/` and owning docs current.
- **Verify & slice cleanly:** run all relevant checks from `AGENTS.md`, report exact outcomes, and split work into cohesive, checked commits without premature scaffolding.
- Never take external or destructive actions beyond explicit user authorization.

## Return

Files changed and why, exact verification commands/results, commit hashes (if committed), and any unresolved risk.

## Must not

- Re-plan beyond the authorized task, add speculative features, or leave unused code/seams for future PRs.
- Hide failed checks, skip `openapi:check`, or claim unverified work.
- Review or sign off your own implementation.
- Launch other subagents.
