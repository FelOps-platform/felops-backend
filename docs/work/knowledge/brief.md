# Feature brief: Workspace Knowledge

- **Status:** In Progress
- **Created:** 2026-11-28 · **Plan:** [plan.md](plan.md) · **Issue:** [Notion — Knowledge](https://app.notion.com/p/42315d65fe7c81c9ab62fc045c1018e2)

## Context & goal

Workspace owners need a shared knowledge source library (website URLs and uploaded PDF, DOCX, and TXT files) that tracks asynchronous ingestion by the AI Service and lets agents select ready sources (`ADR-0010`).

The database tables already exist. Delivering this work unlocks end-to-end workspace knowledge management, private file storage, AI Service ingestion/purge integration, and ingestion status callbacks.

## Non-goals

- Agent-specific source uploads (`ADR-0010` supersedes them).
- Editing source metadata, source versioning, bulk uploads, or scheduled URL re-ingestion.
- Non-knowledge AI webhook handlers (approvals, messages, jobs) beyond the shared receiver.
- Database schema migrations.

## User flows

1. **Browse & filter:** Workspace owners list, search by name, and filter workspace sources by type and availability, sorted newest-first with pagination.
2. **Inspect details:** Opening a source displays its metadata, any ingestion error, and the names of assigned agents.
3. **Add URL or file:** Submitting a public website URL or a PDF, DOCX, or TXT file stores uploaded files privately and queues asynchronous ingestion.
4. **Ingestion completion:** AI Service webhooks update a source from `Processing` to `Ready` or `Failed`.
5. **Retry failure:** Workspace owners retry a `Failed` source with fresh access credentials.
6. **Remove source:** Deleting a source purges its vectors in the AI Service, then removes the source record, agent assignments, and private file.

## Acceptance criteria

- [ ] **AC-1 (Browse & isolation):** Workspace owners can list, search, filter, and inspect workspace sources (including assigned agent names and ingestion errors); non-owners receive not-found.
- [ ] **AC-2 (Deduplication):** Duplicate URLs (after normalization) and duplicate files (by content hash) are rejected with identifying details of the existing source and leave no orphaned files.
- [ ] **AC-3 (Input safety):** Private or internal URLs, unsafe redirects, unreachable pages, empty files, files over 10 MB, and spoofed file types are rejected cleanly.
- [x] **AC-4 (Webhook idempotency):** Ingestion status callbacks transition sources to `Ready` or `Failed` idempotently, ignoring duplicate deliveries, stale processing updates, and deleted sources.
- [ ] **AC-5 (Safe retries):** Non-failed sources cannot be retried, concurrent retries cannot double-dispatch ingestion, and upstream failures during retry restore the source to `Failed`.
- [ ] **AC-6 (Safe deletion):** Failed vector purges leave the source and its agent assignments intact so deletion can be retried safely.
- [ ] **AC-7 (Contract sync):** Published client and internal OpenAPI specs match the implemented endpoints.

## References

- [Knowledge feature design](../../features/knowledge.md)
- [API design outline](../../api/api-design-outline.md)
- [AI Service contract §6 & §9](../../ai-service-integration/ai-service-contract.md)
- [ADR-0010: Workspace-only knowledge](../../adr/ADR-0010-workspace-only-knowledge.md)

## Open decisions

None — all storage, validation, UI alignment, mock-mode, and delivery decisions are settled in [plan.md](plan.md).
