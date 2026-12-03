# Knowledge

Workspace Knowledge is the only source library for agents.

> **Status:** Implemented (`GET/POST /api/v1/workspaces/:workspaceId/knowledge`, `GET/DELETE /api/v1/workspaces/:workspaceId/knowledge/:sourceId`, `POST /api/v1/workspaces/:workspaceId/knowledge/:sourceId/retry`, and `POST /webhooks/ai` `ingestion.status`).

Agent source assignments are configured in [Agents](agents.md).

## 1. Workflows

### Browse workspace knowledge

- **Where:** Workspace Knowledge page.
- **Flow:**
  1. The frontend sends `GET /api/v1/workspaces/{workspace_id}/knowledge?page=1&limit=20&search=&type=&status=` and loads a paginated workspace source library.
  2. Each row returns `id`, `name`, `description`, `type`, `availability`, `assignedAgentsCount`, `createdAt`, and `updatedAt`.
  3. Availability is `ready`, `processing`, or `failed`.
  4. Search and filters (`type` in `pdf | docx | txt | url`, `status` in `ready | processing | failed`) narrow the list; empty query values are treated as omitted.
  5. The list is sorted by newest first (`created_at DESC, id DESC`).

### View source detail

- **Where:** Source Availability modal (`More` action on a knowledge row) and post-upload status polling.
- **Flow:**
  1. The frontend sends `GET /api/v1/workspaces/{workspace_id}/knowledge/{source_id}`.
  2. The Backend returns the source metadata (`id`, `name`, `description`, `type`, `availability`, `url`, `errorMessage`, `assignedAgentsCount`, `createdAt`, `updatedAt`) along with `assignedAgents: [{ id, name }]` sorted by agent name.
- **Errors:**
  - `404 NOT_FOUND`: the workspace (`workspace`) or source (`knowledge_source`) does not exist.

### Add a source

- **Where:** Workspace Knowledge page.
- **Flow:**
  1. The user selects a file upload or website URL.
  2. Files must be PDF, DOCX, or TXT up to 10 MB (sent via `multipart/form-data`).
  3. A website URL must be publicly reachable (`http`/`https`, sent via `application/json` or `multipart/form-data`). The Backend normalizes the URL, blocks private/loopback IPs (SSRF protection), and performs a bounded reachability check (lightweight `GET`, up to 5 SSRF-checked redirects, 10-second total budget).
  4. The user enters a source name and optional description.
  5. The frontend sends `POST /api/v1/workspaces/{workspace_id}/knowledge`.
  6. The Backend validates, hashes the content, and checks for a duplicate.
  7. If the content exists, it returns `409 DUPLICATE_SOURCE` with `details` identifying the existing source.
  8. It does not create a source, ingest again, or overwrite the existing metadata.
  9. Otherwise it uploads file bytes to private object storage (for file sources), stores a new source with a `source_id`, and sends `POST /workspaces/{workspace_id}/knowledge-sources` to the AI Service with `source_id` and `ref` (target URL or short-lived 30-minute signed download URL).
  10. The AI Service starts ingestion and returns `202`. The Backend returns `202 Accepted` with the created source summary (`availability: "processing"`).
  11. The AI Service reports completion through `POST /webhooks/ai` (`ingestion.status`); the source becomes `ready` or `failed`.
- **Errors:**
  - `409 DUPLICATE_SOURCE`: the content already exists in this workspace; `details` includes the existing source's `sourceId`, `name`, and `availability`.
  - `422 VALIDATION_ERROR`: unsupported type, invalid/blocked/unreachable URL, invalid/empty file, or invalid source name.
  - `413 PAYLOAD_TOO_LARGE`: the file exceeds 10 MB.
  - `502 UPSTREAM_INVALID_RESPONSE`: the AI Service returned an unusable response.
  - `503 UPSTREAM_UNAVAILABLE`: storage or the AI Service is unavailable; `details.service` identifies which one (`storage` or `ai_service`).

### Retry a failed source

- **Where:** Knowledge table (`Source Availability` modal) or failed-processing screen.
- **Flow:**
  1. The frontend sends `POST /api/v1/workspaces/{workspace_id}/knowledge/{source_id}/retry`.
  2. The Backend verifies the source is `failed`, atomically transitions it to `processing`, and supplies a fresh `ref` (new 30-minute signed download URL for files, or stored URL).
  3. The Backend sends `POST /workspaces/{workspace_id}/knowledge-sources/{source_id}/retry` to the AI Service.
  4. The AI Service re-queues ingestion and returns `202`. The Backend returns `202 Accepted` with the updated source summary (`availability: "processing"`).
  5. If storage signing or AI Service dispatch fails, the Backend restores the source to `failed` with its prior `errorMessage`.
- **Errors:**
  - `404 NOT_FOUND`: the workspace or source does not exist.
  - `409 SOURCE_NOT_FAILED`: the source is not failed.
  - `502 UPSTREAM_INVALID_RESPONSE`: the AI Service returned an unusable response.
  - `503 UPSTREAM_UNAVAILABLE`: storage or the AI Service is unavailable.

### Remove a source

- **Where:** Knowledge table (`Source Availability` modal); confirmation step.
- **Flow:**
  1. The confirmation names the source and warns that agent assignments will be removed.
  2. The frontend sends `DELETE /api/v1/workspaces/{workspace_id}/knowledge/{source_id}`.
  3. The Backend sends `DELETE /workspaces/{workspace_id}/knowledge-sources/{source_id}` to the AI Service to purge the source vectors.
  4. After a successful purge, the Backend deletes the source and its agent assignments (`ON DELETE CASCADE`), performs best-effort deletion of the private file object, and returns `204 No Content`.
- **Errors:**
  - `404 NOT_FOUND`: the workspace or source does not exist.
  - `502 UPSTREAM_INVALID_RESPONSE`: the AI Service returned an unusable response.
  - `503 UPSTREAM_UNAVAILABLE`: the AI Service is unavailable; the source and assignments remain and the delete can be retried.

## 2. Ingestion and retrieval

- Source identity is content-based: normalized URLs and cryptographic hashes for files.
- A source is stored once per workspace and can be assigned to many agents.
- Ingestion is asynchronous.
- The AI Service persists the job before returning `202`; jobs survive restarts.
- Only `Ready` sources from the workspace can be assigned.
- The AI Service owns parsing, chunking, embedding, vector writes, and purges.
- The Backend owns source metadata, assignments, hashing, and deduplication.

```mermaid
sequenceDiagram
  participant Frontend
  participant Backend
  participant AI as AI Service
  participant Qdrant
  Frontend->>Backend: add source
  Backend->>Backend: validate, hash, dedupe, store source
  Backend->>AI: POST knowledge source (source_id, ref)
  AI->>AI: persist ingestion job
  AI-->>Backend: 202 processing
  AI->>Qdrant: write workspace vectors
  AI->>Backend: webhook ingestion.status
  Frontend->>Backend: poll status or refresh
```

## 3. Future work

- Source versioning and bulk upload.
- Scheduled website URL re-ingestion to avoid stale data after website updates.
- Direct-to-object-storage uploads via Backend-issued presigned upload URLs (two-step upload + async verification/deduplication) if file size limits or upload concurrency grow beyond Backend streaming capacity.
- Periodic object-storage garbage-collection job (or `pending_blob_deletions` outbox) to sweep unreferenced Cloudinary blobs if best-effort deletion fails during a storage outage.

## 4. Decisions

- Duplicate content is rejected and identifies the existing workspace source.