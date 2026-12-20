# Manual Sync Outbox v21 — Phase 1

## Scope
This phase establishes a durable local outbox and conflict classification. It does not connect to Supabase or transmit data.

## IndexedDB v6
- Adds `syncQueue` with auto-increment local key and unique operationId index.
- Tracks deviceId, entityType/entityId, operationType, payload, baseRevision, localRevision, status, attempts, timestamps, and lastError.
- Pending records are retained locally until an explicit sync protocol acknowledges them.

## Conflict rule
- Missing remote entity: candidate insert.
- Remote revision equals local baseRevision: candidate update.
- Remote operationId equals local operationId: already applied; safe to acknowledge idempotently.
- Any other remote revision: mark as conflict. Never silently overwrite.

## Safety boundary
No Supabase writes, schema changes, credentials, or automatic background sync are part of this phase. Next integration step is to enqueue each successful local business transaction in the same IndexedDB transaction, then implement an authenticated, owner-scoped Supabase protocol with server-side idempotency and compare-and-swap revision checks.
