# Service Evolution Roadmap

This document captures the phased architecture plan for evolving `server-monitor` from a single-node uptime monitor into a multi-tenant SaaS monitoring service without throwing away the core queue and validator design.

---

## Stage 1 — Single-Node MVP (Current → ~20 Sites)

- **Infrastructure:** Single dedicated Ubuntu VM (2 vCPU, 952 MiB RAM, 1 GiB swapfile with `vm.swappiness=10`, ~3.9 GB free disk prior to swap, raised open-file limit via `/etc/security/limits.d/99-nofile.conf` and PM2 `LimitNOFILE`).
  - PM2 `max_memory_restart` is lowered to `400M` in `ecosystem.config.cjs` so Node restarts gracefully before the Linux OOM killer triggers.
  - `pm2-logrotate` is enabled (`max_size: 10M`, `retain: 7`, `compress: true`) to keep log disk usage bounded on the small disk.
  - Upgrade path before Stage 2: 2 vCPU / 2–4 GB RAM instance when monitoring more sites.
- **Storage & Queue:** Single Node process using `better-sqlite3` (`state/state.db` in WAL mode with `busy_timeout = 5000` and `synchronous = NORMAL`) shared between test state and the persistent background link-check queue (`QueueStore` interface implemented by `SqliteQueueStore`).
  - Read-only queue inspection (`src/queueStatus.js`) also sets `busy_timeout = 5000` so concurrent reads never hit transient `SQLITE_BUSY` errors.
  - Two tables: `queue_jobs` and `queue_items`.
  - No Redis or extra worker daemon required.
- **Restart Recovery:** Because `ecosystem.config.cjs` restarts PM2 daily at 03:00 (`cron_restart: "0 3 * * *"`), `QueueWorker.start$()` calls `resetStaleInProgress$()` to requeue interrupted items and `pruneCompletedJobs$()` to keep `state.db` compact (default 7-day retention).
- **Workload Separation:** `QueueWorker` runs separately from `Pinger`'s main uptime loop while sharing `#lastRunByDomain` / `sameDomainDelayMs` so bulk link checks never stack requests on top of fast uptime checks.
- **Why `GET` with `discardBody: true` (instead of `HEAD`):**
  - Exercises the real `GET` route on PHP/CMS sites, catching rendering/template `500` errors and avoiding `405 Method Not Allowed` or cache discrepancies.
  - Drains the response stream via `res.resume()` without buffering body chunks in RAM (safe on 952 MiB RAM).
  - Closes connections cleanly (avoiding Nginx `499` premature-close logs and socket leaks against `ulimit -n 1024`).
  - Does not follow redirects on queued page checks, so `301`/`302` entries in a sitemap fail the `200` status check (`QueueSitemapLinks` passes `followRedirects: true` only when fetching child `<sitemapindex>` documents).
  - The `method` column remains configurable on queue items if `HEAD` is ever needed for specific sites.
- **Scope & Reliability:**
  - `JsFetch` closes unread response streams via `close()` (called in `ResponseTest.execute$()`'s `finally` block and `QueueSitemapLinks` fetcher) so failing early or header-only checks never leak sockets.
  - `JsFetch` enforces a default 10 MiB buffered response cap (`maxResponseBytes`) and a hard total request deadline (`totalTimeout`, defaulting to `timeout`) so oversized responses or slow-trickle streams cannot exhaust RAM or stall `QueueWorker`.
  - Configured as its own separate test entry (independent schedule, notification channel, status codes, and pacing).
  - Checks page `<url><loc>` entries only (namespaced tags like `<image:loc>` are ignored); nested `<sitemapindex>` crawling is supported via `followSitemapIndex` with `maxDepth`, `maxSubSitemaps`, and `maxUrls` caps.
  - Decodes basic XML entities and deduplicates URLs while preserving order.
  - Per-job `delayBetweenRequestsMs` (default `3000ms`), persisted via `queue_jobs.next_run_at`, paces consecutive requests for each sitemap job independently.
  - Accepts a configurable `validStatusCodes` list (default `[200]`).
  - Retries failed items once (`maxAttempts: 2`) after a short delay to suppress transient network blips.
  - Circuit-breaker early stop via `maxFailures` (default `5`, set `0` or `null` to disable) and optional `maxFailureStatusCodes` (exact codes or wildcard patterns like `'5xx'` and `'50x'`; `null` counts all failures): marks remaining pending URLs `skipped` and alerts immediately if a widespread outage hits.
  - Sends one grouped failure summary per completed job (capped at the first 10 failing URLs + remaining count) via the test's existing Slack/Discord/Telegram notifier.
  - Webhook URLs/tokens are kept in memory (looked up by `test_name`), never persisted in queue rows.

### Clean Seams Built in Stage 1

1. **`QueueStore` interface (`src/lib/queue/QueueStore.js`):** Swap `SqliteQueueStore` for `PostgresQueueStore` or a Redis/BullMQ adapter without changing `QueueWorker` or `QueueSitemapLinks`.
2. **Serializable job payloads:** Queue rows store only plain data (`url`, `domain`, `valid_status_codes`, `method`, `max_attempts`, `delay_between_requests_ms`), keeping jobs decoupled from closures and secrets.
3. **Separate worker lane:** `QueueWorker` can later be deployed as a standalone process or separate pool so bulk crawls never delay latency-sensitive uptime checks.

---

## Stage 2 — Multi-Tenant Service (50–500 Sites, ~50k–250k Checks/Day)

- **Infrastructure:**
  - **1× Control Plane + DB VM** (2–4 vCPU, 4–8 GB RAM, SSD): API/Web UI, scheduler, PostgreSQL.
  - **2× Stateless Worker VMs** (2 vCPU, 2–4 GB RAM each, e.g., **EU + US**): Pull jobs and run HTTP checks. Multi-region checks confirm failures before alerting, eliminating trans-Atlantic false alarms.
- **Key Architectural Changes:**
  - **Declarative monitors:** Replace `import()`-loaded `tests/*.js` files with JSON monitor definitions stored in PostgreSQL (e.g., `{ url, intervalMs, validators: [{ type: "IsStatusCode", args: [200] }] }`) instantiated through a validator registry.
  - **PostgreSQL as DB + Queue:** Implement `PostgresQueueStore` using `SELECT ... FOR UPDATE SKIP LOCKED` to coordinate multiple stateless workers without introducing Redis yet.
  - **Diff-based stateful alerting:** Replace `BaseNotifier`'s 1-hour message deduplication with incident state transitions (`UP` → `DOWN` → `RECOVERED`) and sitemap diffs (e.g., *"2 new 404s since yesterday, 1 resolved"*).
  - **OS & connection tuning:** Raise `ulimit -n` to `65536` on worker nodes and enable per-domain HTTP keep-alive agents for bulk sitemap crawls to reduce TLS handshake overhead.

---

## Stage 3 — Scale-Out SaaS (1,000+ Sites, Millions of Checks/Day)

- **Infrastructure:**
  - Managed PostgreSQL with partitioned check-history tables and retention policies (e.g., 30–90 days).
  - **Redis + BullMQ** (or NATS) for per-tenant fair queuing, per-domain rate-limited queues, and explicit priority lanes separating fast uptime pings from bulk crawls.
  - Independently autoscaled **uptime-worker** and **crawl-worker** pools.

---

## Non-Negotiable Security & Abuse Guardrails (Before External Users)

Before allowing untrusted or external users to submit URLs or sitemaps, implement:

1. **SSRF & DNS-rebinding protection:** Resolve DNS before connecting and reject loopback (`127.0.0.0/8`, `::1`), private ranges (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254.169.254`), and pin the resolved IP on connect.
2. **Domain ownership verification:** Require DNS TXT, meta tag, or well-known file verification before crawling a sitemap so an attacker cannot submit a forged sitemap listing victim URLs to amplify traffic.
3. **Hard per-tenant resource caps:**
   - Maximum sitemap XML payload size (e.g., 10 MB) and `<sitemapindex>` recursion depth (e.g., max 2).
   - Tiered daily URL crawl quotas (e.g., 500 / 5,000 / 25,000 URLs per site/day).
   - Strict per-request timeouts and body discarding when only status codes are checked.
4. **Encrypted credentials at rest:** Encrypt customer Slack/Discord/Telegram webhooks and custom request auth headers in PostgreSQL using envelope encryption / KMS.
