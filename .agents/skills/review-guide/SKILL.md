---
name: review-guide
description: "Use after implementing a feature or when given a branch, diff, or PR to produce a fast, human-leverage review guide focused on behavior, risks, and decisions."
---

# Code Review Guide

Produce a fast, high-leverage review guide designed for a **human owner/architect** reviewing
AI-implemented code. Do **not** ask the human to re-verify line-level mechanics that tests, linters,
and the `reviewer` agent already checked—focus strictly on **behavior, limits, production risks,
security boundaries, and irreversible decisions**, using compact diagrams to make core flows instant
to grasp.

## 1. Ground Truth First

Inspect primary sources directly before writing—never draft from memory:

1. **Diff & branch:** `git status -sb`, `git log --oneline <base>..HEAD`, and `git diff --stat <base>..HEAD` (or `bash bin/diff.sh` if untracked files exist).
2. **Core files & intent:** Read the changed files and linked brief/plan (`docs/work/<slug>/`) to surface real thresholds, architectural choices, and failure paths.
3. **Checks:** Report only commands actually run on `HEAD`.

## 2. Adaptive Size & Line Budget

| Tier | Criteria | Shape |
| --- | --- | --- |
| **Small** | ≤ ~100 LOC, single concern, low risk | ≤ ~25 lines: **Snapshot** + **Behavior & Key Choices** |
| **Standard** | ~100–400 LOC, multi-layer, no migrations/security boundaries | **Snapshot** + **Core Flows (1–2 Mermaid diagrams)** + **Decisions & Risks** + **File Map** |
| **High-Risk** | > ~400 LOC or touches auth/tenancy, migrations, concurrency, external I/O, or contracts | **Snapshot** (with Deploy flags) + **Core Flows (compact Mermaid diagram per major workflow)** + **Decisions & Production Risks** + **Untested Boundaries** + **File Map** |

## 3. Human-Leverage & Visual Flow Rules

- **Visualize every core flow:** For Standard and High-Risk changes, include a compact Mermaid diagram (`flowchart LR` or `sequenceDiagram`, ≤ 8 nodes each) for each major workflow (e.g., Create, Retry/Delete, Webhook) showing auth/tenancy gates, state transitions, external I/O, and rollback paths. Diagrams replace prose narration.
- **Skip mechanical code checks:** Never tell the human to verify `WHERE` clauses, error-code mappings, `finally` cleanups, or Zod bounds that automated tests and the `reviewer` agent already proved.
- **Lead with decisions & thresholds:** Surface every magic number, limit, timeout, storage strategy, or contract choice (e.g., `10 MB`, `10s`, `diskStorage`, sync vs. async) so the human can quickly approve or challenge it.
- **Think like production ops (adversarial mindset):** Ask what breaks under real load, constrained RAM/CPU, hostile input, slow third parties, or multi-instance deploys—especially where tests use mocks.
- **Zero repetition & vertical scannability:** Follow `docs/standards/document-conventions.md` (`## Readability & formatting`)—one idea per bullet, no comma-packed file or field dumps. Summarize passing automated checks in one line; never add a redundant bottom checklist.
- **Give an explicit Reading Path (read vs. skip):** Never dump the full diff on the human. Call out the **2–4 core files** worth reading (migrations, public types/seams, and `*.service.ts` for tenancy, locks/transactions, error codes, and external I/O), list the key `it('...')` test titles to skim, and explicitly mark generated files (`snapshot.json`, `openapi.*.yaml`) and thin Express plumbing (`routes`, `controller`, `schemas`, `mapper`, `repository`) as safe to skip.

## 4. Output Template

Drop sections that don't apply. Quote Mermaid node labels containing special characters and avoid HTML tags.

````markdown
# Review Guide — <Feature / Slice> (`<branch>`)

- **Behavior:** <1–2 sentences on what changes for users/clients> · **Out of scope:** <deferred items>
- **Diff:** `<branch>` (`<sha>`) on `<base>` · <N> commits · ~<N> core LOC · **Tier:** Small | Standard | High-Risk
- **Deploy flags:** *(only if applicable)* <migrations, secrets, external dashboard settings, rollback safety>
- **Verified automatically:** <1-line passing summary (lint/typecheck/tests/reviewer)>

## Core Flows *(Standard & High-Risk — 1 compact diagram per major workflow)*

### <Workflow 1 — e.g., Create Flow>

```mermaid
flowchart LR
  In["Entry"] --> Guard["Auth / Limits"] --> Core["DB / External I/O"] --> Out["Response"]
```

### <Workflow 2 — e.g., Retry / Delete Flow>

```mermaid
sequenceDiagram
  Client->>API: Request
  API->>DB: Lock / Update
  API->>Upstream: External Call
```

## Decisions & Production Risks *(Where your judgment matters)*

- **<Scaling / ops risk>** ([`file.ts` (L10)](file:///abs/path/to/file.ts#L10)): <Concrete production failure mode under real load/constraints + alternative if you want to change it>.
- **<Product / contract threshold>** ([`constants.ts` (L12)](file:///abs/path/to/constants.ts#L12)): <Current value, why it was chosen, and trade-off>.
- **<Security / coupling trade-off>** ([`file2.ts` (L40)](file:///abs/path/to/file2.ts#L40)): <Residual risk not eliminated by MVP design>.

## Untested / Mocked Boundaries *(High-Risk or external integrations)*

- <External service, live permission setting, or multi-instance behavior mocked in CI that needs live verification or explicit acceptance>.

## Reading Path *(What to read vs. skip — ~15 min max)*

**Read first (2–4 files max)**
- [`migration.sql`](file:///abs/path/to/migration.sql) — *(if present)* Check safety on existing rows.
- [`core-seam.ts`](file:///abs/path/to/core-seam.ts) — Public types, enums, and cross-module boundaries.
- [`feature.service.ts`](file:///abs/path/to/feature.service.ts) — Focus on tenancy, locks/transactions, error codes, and external I/O.

**Skim test coverage (titles only, skip setup)**
- `<Edge case 1 proven by integration test>`
- `<Edge case 2 proven by integration test>`

**Safe to skip** *(verified by TypeScript, ESLint, `openapi:check`, PGlite tests, and `reviewer`)*
- Generated files: `snapshot.json`, `openapi.*.yaml`
- Thin Express plumbing: `routes.ts`, `controller.ts`, `schemas.ts`, `mapper.ts`, `repository.ts`
````

## 5. Anti-Patterns

- Asking the human to re-verify unit-tested code mechanics ("Check that `X` returns `413`", "Check that `finally` cleans up")
- Alphabetical file dumps, line-by-line narration, or redundant checklists
- Explaining multi-step workflows in walls of text when a 5-node Mermaid diagram shows it in 3 seconds
- Hiding operational risks (RAM/OOM, timeouts, third-party limits) behind "all tests pass"
