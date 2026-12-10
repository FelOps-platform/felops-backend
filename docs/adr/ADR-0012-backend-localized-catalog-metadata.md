# ADR-0012: Backend-served localized metadata for Integrations and Actions

- **Status:** Accepted (amends ADR-0006 display-text ownership for integrations and actions)
- **Date:** 2026-12-07
- **Deciders:** FelOps backend team
- **Area:** architecture, api, integrations

## Context

[ADR-0006](ADR-0006-code-backed-catalogs.md) placed integration and built-in action definitions in Backend code while assigning all user-facing display text to frontend localization files.

As integrations grow, that split creates three problems:

- **Duplicated catalog registries:** Frontend code must maintain a hardcoded map of every built-in integration and action in sync with Backend code.
- **Broken localized search:** Backend search (`GET .../actions?search=`) cannot match localized names or Arabic text when the Backend holds keys only.
- **Coupled releases:** Adding a new Shopify or CRM tool requires a coordinated frontend deploy before users see a readable name or description.

Meanwhile, finite static enums (`channel_type`, `sideEffect`, `availability`, `category`) rarely change and belong in frontend i18n, proper-noun brand names (`Shopify`, `Slack`, `Salesforce`) stay untranslated, and LLM-facing tool descriptions must remain strictly separate from UI text.

## Decision

Localization ownership across Backend APIs follows a **three-tier rule**:

| Tier | Scope | Ownership & API contract |
| --- | --- | --- |
| **1. Finite, mostly static enums** | `category`, `sideEffect`, `availability`, `connectionStatus`, `knowledge.type`, `channel_type` | **Frontend localization.** Backend validates, filters, and returns stable lowercase slugs; frontend translates them. |
| **2. Proper-noun brand names** | Integration `name`, action `integrationName` (e.g. `Shopify`, `Slack`) | **Canonical non-localized string on Backend.** Returned verbatim across all locales. |
| **3. Extensible per-item catalog text** | Action `name`, `shortDescription`, `effectSummaryTemplate`; integration `description` | **Backend localized.** Compile-time required per supported locale (`en`, `ar`), resolved via `Accept-Language` with `en` fallback. Approvals freeze `{ en, ar }` JSONB snapshots on creation. |

**Contract boundaries**
- Client endpoints resolve locale from `Accept-Language`, defaulting unsupported or missing headers to `en`.
- `llmDescription` on built-in actions is strictly LLM-only—sent exclusively on `GET /internal/catalog`, never returned to clients.
- Client responses include catalog metadata alongside stable `toolKey`/`integrationKey` identifiers (exact shapes live in [openapi.client.yaml](../api/openapi.client.yaml)):
  - **Integrations:** canonical brand `name`, localized `description`, and static enum `category`.
  - **Actions:** localized `name` and `shortDescription`, canonical `integrationName`, and static enums `category` and `sideEffect`.
  - **Agents, Executions, Approvals:** localized catalog metadata (`null` only for removed legacy tools so clients fall back safely to the raw key).
- Frontend localization owns static UI chrome (navigation, buttons, status pills, validation/error copy) and all Tier-1 finite enums.

## Alternatives considered

### Option A: Keep frontend-only catalog localization (original ADR-0006)

**Benefits**
- All UI text stays in frontend i18n JSON files with zero locale handling on the Backend.

**Costs**
- Frontend duplicates every integration and action catalog entry.
- Backend search cannot match localized names or Arabic queries.
- Adding new tools couples Backend and frontend releases.

**Reason rejected:** Unnecessary friction for a data-driven integrations and actions UI.

### Option B: Three-tier localization with Backend-served catalog text via `Accept-Language` (Selected)

**Benefits**
- Frontend stays purely data-driven for per-item Integration and Action text; new tools ship with zero frontend deploy.
- Server-side search works in every supported locale.
- Stable enum filters (`category`, `availability`, `side_effect`) stay language-independent and validated.
- Proper-noun brand names are never mangled by translation.
- Future custom actions fit the exact same response shape.

**Costs**
- Integration and action translations live alongside Backend code definitions.
- Switching UI language requires refetching catalog endpoints with the new `Accept-Language` header.

**Reason selected:** Matches standard extensible catalog architecture and keeps finite enums consistent without adding catalog DB tables.

### Option C: Store catalog translations in PostgreSQL

**Benefits**
- Translations are editable without a Backend deploy.

**Costs**
- Reintroduces the two-sources-of-truth drift that ADR-0006 eliminated for code-backed built-in tools.

**Reason rejected:** Built-in tools already require code deploys for handlers; keeping translations in code guarantees zero drift.

## Consequences

**Benefits**
- Adding new built-in integrations or actions requires no frontend release (provided they use an existing `category` enum).
- `GET .../actions` supports localized `search` alongside language-independent enum filters.
- Additive fields stay backward-compatible for clients reading keys only.

**Trade-offs and risks**
- Backend contributors must provide `en` and `ar` `translations` for every new integration or action (enforced at compile time).
- Frontend language switching must invalidate cached Integrations, Actions, Agents, Executions, and Approvals queries.

**Operations**
- **Migration:** `approvals.effect_summary` changes from `varchar(1000)` to `jsonb` for frozen `{ en, ar }` snapshots; catalog definitions stay in code with zero catalog tables.
- **Rollback:** Additive API fields revert cleanly via `git revert`.
- **Monitoring:** No new runtime infrastructure required.
- **Documentation:** Amend [ADR-0006](ADR-0006-code-backed-catalogs.md) and sync [architecture.md](../architecture.md), [api-design-outline.md](../api/api-design-outline.md), [engineering-conventions.md](../standards/engineering-conventions.md), feature docs, and `bin/check-backend-docs.sh`.

## Follow-ups

- [x] Implement `Accept-Language` resolution, static `category` enum, and localized `translations` in Slice 1 of [Actions & Approvals](../work/actions-approvals/plan.md).
- [ ] Align Spec 1A (Integrations & Shopify) provider tool definitions with localized `translations` and `ActionCategory` values.

## References

- [ADR-0006: Code-backed integration, action, and channel definitions](ADR-0006-code-backed-catalogs.md)
- [Actions & Approvals brief](../work/actions-approvals/brief.md) and [plan](../work/actions-approvals/plan.md)
- [API design outline](../api/api-design-outline.md)
- [Engineering conventions](../standards/engineering-conventions.md)
