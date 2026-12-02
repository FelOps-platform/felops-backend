---
name: review-guide
description: "Use after implementing a feature or when given a branch, diff, or PR to produce a fast, human-leverage review guide focused on behavior, risks, and decisions."
---

# Code Review Guide

Produce a fast, high-leverage review guide designed for a **human owner/architect** reviewing
AI-implemented code. Do **not** ask the human to re-verify line-level mechanics that tests, linters,
and the `reviewer` agent already checked—focus strictly on **behavior, limits, production risks,
security boundaries, and irreversible decisions**.

## 1. Ground Truth First

Inspect primary sources directly before writing—never draft from memory:

1. **Diff & branch:** `git status -sb`, `git log --oneline <base>..HEAD`, and `git diff --stat <base>..HEAD` (or `bash bin/diff.sh` if untracked files exist).
2. **Core files & intent:** Read the changed files and linked brief/plan (`docs/work/<slug>/`) to surface real thresholds, architectural choices, and failure paths.
3. **Checks:** Report only commands actually run on `HEAD`.

## 2. Adaptive Size & Line Budget

| Tier | Criteria | Max Length & Shape |
| --- | --- | --- |
| **Small** | ≤ ~100 LOC, single concern, low risk | ≤ ~25 lines: **Snapshot** + **Behavior & Key Choices** |
| **Standard** | ~100–400 LOC, multi-layer, no migrations/security boundaries | ≤ ~50 lines: **Snapshot** + **Behavior & Flow** + **Decisions & Risks** + **File Map** |
| **High-Risk** | > ~400 LOC or touches auth/tenancy, migrations, concurrency, external I/O, or contracts | ≤ ~75 lines: **Snapshot** (with Deploy flags) + compact **Flow** (≤ 6 nodes) + **Decisions & Production Risks** + **Untested Boundaries** + **File Map** |

## 3. Human-Leverage Rules

- **Skip mechanical code checks:** Never tell the human to verify `WHERE` clauses, error-code mappings, `finally` cleanups, or Zod bounds that automated tests and the `reviewer` agent already proved.
- **Lead with decisions & thresholds:** Surface every magic number, limit, timeout, storage strategy, or contract choice (e.g., `10 MB`, `5s`, `memoryStorage`, sync vs. async) so the human can quickly approve or challenge it.
- **Think like production ops (adversarial mindset):** Ask what breaks under real load, constrained RAM/CPU, hostile input, slow third parties, or multi-instance deploys—especially where tests use mocks.
- **Zero repetition & short bullets:** 1–2 lines per bullet. One-line summary for passing automated checks; never add a separate bottom checklist.
- **Link, don't narrate:** Attach clickable `file://` links only to the exact decision points or risky boundaries so the human can jump straight there if they care.

## 4. Output Template

Drop sections that don't apply. Quote Mermaid labels containing special characters and avoid HTML tags.

````markdown
# Review Guide — <Feature / Slice> (`<branch>`)

- **Behavior:** <1–2 sentences on what changes for users/clients> · **Out of scope:** <deferred items>
- **Diff:** `<branch>` (`<sha>`) on `<base>` · <N> commits · ~<N> core LOC · **Tier:** Small | Standard | High-Risk
- **Deploy flags:** *(only if applicable)* <migrations, secrets, external dashboard settings, rollback safety>
- **Verified automatically:** <1-line passing summary (lint/typecheck/tests/reviewer)>

## Flow *(High-Risk or ≥ 3 layers; ≤ 6 nodes)*

```mermaid
flowchart LR
  In["Entry"] --> Guard["Auth / Limits"] --> Core["DB / External I/O"] --> Out["Response"]
```

## Decisions & Production Risks *(Where your judgment matters)*

- **<Scaling / ops risk>** ([`file.ts` (L10)](file:///abs/path/to/file.ts#L10)): <Concrete production failure mode under real load/constraints + alternative if you want to change it>.
- **<Product / contract threshold>** ([`constants.ts` (L12)](file:///abs/path/to/constants.ts#L12)): <Current value, why it was chosen, and trade-off>.
- **<Security / coupling trade-off>** ([`file2.ts` (L40)](file:///abs/path/to/file2.ts#L40)): <Residual risk not eliminated by MVP design>.

## Untested / Mocked Boundaries *(High-Risk or external integrations)*

- <External service, live permission setting, or multi-instance behavior mocked in CI that needs live verification or explicit acceptance>.

## File Map *(Optional quick jump)*

| Area | Files | Notes |
| --- | --- | --- |
| Core | `service.ts`, `validator.ts` | <1-line summary> |
| Plumbing & Specs | `routes.ts`, `openapi.yaml`, `*.test.ts` | Standard wiring, generated spec, PGlite tests |
````

## 5. Anti-Patterns

- Asking the human to re-verify unit-tested code mechanics ("Check that `X` returns `413`", "Check that `finally` cleans up")
- Alphabetical file dumps, line-by-line narration, or redundant checklists
- Hiding operational risks (RAM/OOM, timeouts, third-party limits) behind "all tests pass"
- Walls of text or repeating the same facts across multiple sections
