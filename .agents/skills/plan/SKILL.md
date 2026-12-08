---
name: plan
description: "Use for feature-sized, risky, or under-specified work, or when invoked as /plan: clarify, explore, and write the docs/work brief and plan."
---

Plan substantial work rigorously without creating a redundant approval gate.

1. Read `AGENTS.md`, `docs/project-context.md`, and relevant task docs. For API, schema, or service-contract work, also read what the `AGENTS.md` routing table names for that area.
2. Reconcile all inputs (backend docs, tickets, UI designs, external contracts) and review the design critically rather than following it blindly—do not agree by default or silently guess. Use `grill-me-with-doc` when requirements are genuinely under-specified.
3. **Critique the design before locking it:** Because implementers follow the settled plan, `/plan` is the gate to catch design flaws. Stress-test the proposed approach under real-world conditions—concurrent load and resource amplification (memory, connections, I/O, timeouts), partial failures and recovery, abuse/security boundaries, operational limits, and cross-service coupling. Flag any flaw upfront with a concrete alternative and trade-off instead of carrying it into the plan unchallenged; lock a risky compromise only when explicitly accepted.
4. Explore code, conventions, and installed SDK/library capabilities; use the `explorer` subagent for broad mapping.
5. For substantial work, write the brief and plan with `implementation-planner` (skip task docs for routine edits).

A clear request authorizes the work it describes. If the user asked for a plan only, present it and stop; if implementation was requested too, continue with `/implement`. Ask only about a material unresolved decision, a flagged design flaw, or an action `AGENTS.md` reserves for explicit authorization.
