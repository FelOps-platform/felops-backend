# Actions

Actions are code-defined catalog tools that agents can request, with workspace availability controls.

> **Status:** Implemented for workspace action catalog browsing & availability toggles, workspace/agent execution history, and internal AI Service catalog pull & tool execution (`api/src/modules/actions/`, `api/src/modules/internal/`, synced to `docs/api/openapi.client.yaml` and `docs/api/openapi.internal.yaml`). OAuth flows and concrete provider adapters remain planned under [Integrations](integrations.md).

Connection state is owned by [Integrations](integrations.md); agent grants are configured in [Agents](agents.md).

## 1. Workflows

### Browse the action catalog

- **Where:** Actions page.
- **Flow:**
  1. The frontend sends `GET /workspaces/{workspace_id}/actions?page=1&limit=20&search=&integration_key=&category=&availability=&side_effect=`.
  2. The Backend returns a paginated list with tool keys, integration keys, canonical `integrationName`, localized action `name` and `shortDescription` (resolved via `Accept-Language` with `en` fallback), static `category` enum slug, read/write type, availability, assigned-agent counts, and the catalog version, plus aggregate action stats: `Total`, `Enabled`, `Disabled`, and `Unavailable`.
  3. The frontend renders the action names, descriptions, and integration brand names returned by the Backend, and translates finite enum slugs (`category`, `sideEffect`, `availability`) locally.
  4. Search matches localized action text and keys; filters narrow the list by integration, `category` enum, availability, and read/write type.
  5. Selecting a row opens the action detail.
- **Rules:**
  - The list includes all workspace actions from connected integrations, including invalid connections.
  - Actions from integrations the workspace has never connected are not listed.
  - `Enabled` means the connection is healthy and no workspace override disables the action.
  - `Disabled` means the user disabled the action for this workspace.
  - `Unavailable` means the integration connection is invalid and must be reconnected.

### Inspect an action

- **Where:** Action detail.
- **Flow:**
  1. The frontend sends `GET /workspaces/{workspace_id}/actions/{tool_key}`.
  2. The Backend returns canonical `integrationName`, localized `name` and `shortDescription`, static `category` enum slug, read/write type, availability, the workspace setting, and assigned agents.
  3. The frontend renders the action detail and allows availability changes only when the connection is healthy.

### Set workspace action availability

- **Where:** Action detail.
- **Flow:**
  1. The user enables or disables the action for this workspace.
  2. The frontend sends `PUT /workspaces/{workspace_id}/actions/{tool_key}/availability` with `enabled` set to `true` or `false`.
  3. The Backend verifies the workspace, action, and integration connection.
  4. It creates or updates the workspace action setting.
- **Errors:**
  - `404 NOT_FOUND`: the workspace or action does not exist.
  - `409 ACTION_UNAVAILABLE`: the integration must be reconnected before the action can be enabled.
  - `422 VALIDATION_ERROR`: the `enabled` value is invalid.

### Review execution history

- **Where:** Actions page or Agent detail.
- **Flow:**
  1. The frontend sends `GET /workspaces/{workspace_id}/executions?page=1&limit=20&status=` for the workspace view or `GET /workspaces/{workspace_id}/agents/{agent_id}/executions?page=1&limit=20&status=` for Agent detail.
  2. The Backend returns a paginated list of execution records ordered by `createdAt` descending.
  3. The frontend shows action, integration, agent, conversation, status, error, and timing.

## 2. Workspace availability

Workspace action settings are stored only when they differ from the default. No row means enabled by default.

- Invalid credentials do not delete settings or agent grants. They make the actions `Unavailable`.
- Removing an action from the code registry removes its settings and grants.
- Only enabled actions from connected integrations can be assigned to an agent.
- The Backend preserves stored grants for disabled or unavailable actions. They stay locked and are omitted from `agent_config`.
- Approval requirements are configured per agent action grant during action assignment (`requiresApproval` on each enabled action); locked grants keep their stored approval flag unchanged.

```mermaid
stateDiagram-v2
  state "Enabled" as Enabled
  state "Disabled" as Disabled
  state "Unavailable" as Unavailable
  state "Removed" as Removed

  [*] --> Enabled: integration connected
  Enabled --> Disabled: user disables
  Disabled --> Enabled: user enables
  Enabled --> Unavailable: credentials invalid
  Disabled --> Unavailable: credentials invalid
  Unavailable --> Enabled: reconnect with setting enabled
  Unavailable --> Disabled: reconnect with setting disabled
  Enabled --> Removed: explicit disconnect or registry removal
  Disabled --> Removed: explicit disconnect or registry removal
  Unavailable --> Removed: explicit disconnect or registry removal
```

## 3. Future work

- Custom HTTP actions: user-defined URL, method, variables, headers, body, test request, and lifecycle.

## 4. Decisions

- Built-in action definitions and handlers live in code. Database rows represent workspace settings, grants, and executions only.
- The Backend updates workspace action availability to `Unavailable` when a provider call fails due to invalid credentials.
- The Backend owns the catalog registry, tool execution, credentials, and execution history.
- Built-in handlers are selected by tool key in code.
- The Backend verifies provider responses before storing execution results.
- LLM-facing action descriptions in the code registry are sent to the AI Service only and never returned to clients. Per [ADR-0012](../adr/ADR-0012-backend-localized-catalog-metadata.md), the Backend code catalog serves canonical `integrationName`, localized user-facing `name`, `shortDescription` via `Accept-Language` (with `en` fallback), and a static `category` enum slug translated by the frontend.
