# Agents CRUD and Assignments

- **Status:** Done
- **Created:** 2026-11-29 · **Plan:** [plan.md](plan.md)

## Goal

Build the workspace Agents API described in [agents.md](../../features/agents.md) so workspace owners can create, browse, view, edit, and delete agents, and manage each agent's assigned actions and knowledge sources.

## Scope

**In scope**
- All 7 agent management endpoints (list, create, view, edit details, update actions, update knowledge, delete).
- A minimal code-backed action catalog seam so action assignment works now and picks up real tools automatically once the Actions sprint lands.
- Automated PGlite tests, synced client OpenAPI docs, and a `docs/project-context.md` update on completion.

**Out of scope**
- Turn configuration (`agent_config`) assembly — postponed to the AI turns sprint.
- AI instruction enhancement assistant — recorded as future work in [agents.md](../../features/agents.md) only.
- Integrations OAuth, Actions catalog/availability UI endpoints, Knowledge upload/ingestion, Channels, Approvals, and Executions.
- Database migrations — all required tables and delete cascades already exist.

## Acceptance criteria

- [x] **AC-1 (Owner-only workspace access):** Every endpoint requires authentication and returns `404 Not Found` if the workspace or agent does not belong to the caller.
- [x] **AC-2 (Browse agents):** Supports pagination and name search, ordered newest first, showing each agent's 100-character instruction summary and assigned action count.
- [x] **AC-3 (Create an agent):** Saves the agent's name, instructions, and optional initial actions and knowledge sources in one atomic transaction; blocks duplicate names within the same workspace.
- [x] **AC-4 (View an agent):** Returns full instructions along with all assigned actions (with live availability status) and assigned knowledge sources, without pagination.
- [x] **AC-5 (Edit basic info):** Updates name and/or instructions partially, rejects empty edits and duplicate names, and returns `204 No Content`.
- [x] **AC-6 (Update assigned actions):** Validates newly added actions are enabled on connected integrations, removes unchecked enabled actions, and keeps locked (`disabled`, `unavailable`, or unknown) grants intact.
- [x] **AC-7 (Update assigned knowledge):** Validates newly added sources belong to the workspace and are `ready`, removes unchecked ready sources, and keeps `processing` or `failed` assignments intact.
- [x] **AC-8 (Delete an agent):** Hard-deletes the agent and its grants, assignments, conversations, executions, and approvals; detaches assigned channels without deleting them; and leaves workspace knowledge sources intact.

## Open decisions

None.
