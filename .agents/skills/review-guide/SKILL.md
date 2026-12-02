---
name: review-guide
description: "Use after implementing a feature or when given a branch, diff, or PR to produce a fast, scannable, risk-ordered code review guide."
---

# Code Review Guide

Produce a fast, scannable review guide that lets a human reviewer grasp the change in 30 seconds and
spend their attention strictly on high-risk logic and real decisions.

## 1. Ground Truth First

Inspect primary sources directly before writing—never draft from memory:

1. **Diff & branch:** `git status -sb`, `git log --oneline <base>..HEAD`, and `git diff --stat <base>..HEAD` (or `bash bin/diff.sh` if untracked files exist).
2. **Changed code:** Read the core files to verify exact line ranges, invariants, and failure paths.
3. **Intent:** Read the linked brief/plan (`docs/work/<slug>/`) or PR description if one exists.
4. **Checks:** Report only commands actually run on the current `HEAD`.

## 2. Adaptive Size & Line Budget

Keep the guide compact—every extra line taxes reviewer attention:

| Tier | Criteria | Max Length & Shape |
| --- | --- | --- |
| **Small** | ≤ ~100 LOC, single concern, low risk | ≤ ~30 lines: **Snapshot** + **1–2 Focus Stops** |
| **Standard** | ~100–400 LOC, multi-layer, no migrations/security boundaries | ≤ ~60 lines: **Snapshot** + **2–4 Focus Stops** + **Decisions** + **Skip / Skim** |
| **High-Risk** | > ~400 LOC or touches auth/tenancy, migrations, concurrency, external I/O, or contracts | ≤ ~90 lines: **Snapshot** (with Deploy flags) + compact **Flow** (≤ 6 nodes) + **3–4 Focus Stops** + **Decisions** + **Skip / Skim** |

## 3. Speed & Readability Rules

- **Zero repetition:** Never repeat the same fact across sections. Put verification prompts directly inside each Focus Stop and omit separate bottom checklists.
- **Short bullets, bold lead-ins:** Max 1–2 lines per bullet. Cut parameter lists, CIDR enumerations, and syntax narration—link the exact lines instead.
- **Risk-first ordering:** Put security, tenancy, state/concurrency, and rollback paths first. Banish thin routes/controllers, generated specs, lockfiles, tests, and docs to **Skip / Skim**.
- **One-line checks + honest gaps:** Compress passing automated checks into one line (`lint, typecheck, build, openapi:check, 129/129 tests pass`), then call out only what was **not** tested or needs manual verification.
- **Adversarial mindset:** When reviewing code authored in the same session, actively surface 1–3 real assumptions, edge cases, or trade-offs under **Decisions to Sanity-Check**.

## 4. Output Template

Drop sections that don't apply rather than leaving empty stubs. Quote Mermaid node labels with special characters and avoid HTML tags.

````markdown
# Review Guide — <Feature / Slice> (`<branch>`)

- **Change:** <1 sentence: user/API delta> · **Out of scope:** <deferred items>
- **Diff:** `<branch>` (`<sha>`) on `<base>` · <N> commits · ~<N> core LOC · **Tier:** Small | Standard | High-Risk
- **Deploy flags:** *(only if applicable)* <migrations, secrets, external settings, breaking changes>
- **Checks:** <1-line passing summary> · **Gaps:** <what tests did not prove>

## Flow *(High-Risk or ≥ 3 layers; ≤ 6 nodes)*

```mermaid
flowchart LR
  In["Entry"] --> Guard["Auth / Validate"] --> Core["TX / External I/O"] --> Out["Response"]
```

## Where to Spend Your Time (~<N> min)

1. **<Risk Area>** — [`file.ts` (L10-L45)](file:///abs/path/to/file.ts#L10-L45)
   - <1-line intent / invariant>
   - **Check:** <1 sharp falsifiable question on bug class, tenancy, or rollback>

2. **<Next Risk Area>** — [`file2.ts` (L20-L60)](file:///abs/path/to/file2.ts#L20-L60)
   - <1-line intent / invariant>
   - **Check:** <1 sharp falsifiable question>

## Decisions to Sanity-Check *(Standard & High-Risk)*

- **<Trade-off / assumption>** ([`file.ts` (L30)](file:///abs/path/to/file.ts#L30)): <1–2 lines on risk and whether to keep or tighten>.

## Skip / Skim *(Standard & High-Risk)*

| Bucket | Files | Summary |
| --- | --- | --- |
| Wiring | `routes.ts`, `controller.ts` | Standard Express 5 + Zod glue |
| Generated | `openapi.yaml` | Regenerated; `openapi:check` green |
| Tests & Docs | `*.test.ts`, `plan.md` | Covers `<key invariants>` on PGlite |
````

## 5. Anti-Patterns

- Alphabetical file dumps or line-by-line code narration
- Restating the same invariants in TL;DR, walkthrough, and a separate checklist
- Walls of text (multi-sentence bullets, full CIDR/flag lists, per-command check tables)
- Mixing generated specs, lockfiles, or thin boilerplate into Focus Stops
- Claiming checks that were not run on `HEAD`, or hiding coverage gaps
