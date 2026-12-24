import QueueStore from "./QueueStore.js";
import {
    DEFAULT_DELAY_BETWEEN_REQUESTS_MS,
    DEFAULT_MAX_ATTEMPTS,
    DEFAULT_MAX_FAILURES,
    matchesStatusCode,
    normalizeDelayBetweenRequestsMs,
    normalizeMaxAttempts,
    normalizeMaxFailures,
    normalizeStatusCodePatterns
} from "./statusCodePattern.js";

export default class SqliteQueueStore extends QueueStore {
    #db;

    /**
     * @param {import('better-sqlite3').Database} db
     */
    constructor(db) {
        super();
        if (!db) {
            throw new Error('SQLite database instance is required');
        }
        this.#db = db;
    }

    /**
     * @returns {Promise<void>}
     */
    async init$() {
        this.#db.exec(`
            CREATE TABLE IF NOT EXISTS queue_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                test_name TEXT NOT NULL,
                source_url TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                total_count INTEGER NOT NULL DEFAULT 0,
                delay_between_requests_ms INTEGER NOT NULL DEFAULT ${DEFAULT_DELAY_BETWEEN_REQUESTS_MS},
                max_failures INTEGER DEFAULT ${DEFAULT_MAX_FAILURES},
                max_failure_status_codes TEXT,
                next_run_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                completed_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_queue_jobs_test_status
                ON queue_jobs (test_name, status);

            CREATE TABLE IF NOT EXISTS queue_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id INTEGER NOT NULL,
                url TEXT NOT NULL,
                domain TEXT NOT NULL,
                valid_status_codes TEXT NOT NULL DEFAULT '[200]',
                method TEXT NOT NULL DEFAULT 'GET',
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                max_attempts INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_ATTEMPTS},
                next_attempt_at INTEGER NOT NULL DEFAULT 0,
                http_status INTEGER,
                error_message TEXT,
                checked_at INTEGER,
                FOREIGN KEY (job_id) REFERENCES queue_jobs(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_queue_items_claim
                ON queue_items (status, next_attempt_at, domain, id);
            CREATE INDEX IF NOT EXISTS idx_queue_items_job_status
                ON queue_items (job_id, status);
        `);

        // Idempotent transactional migrations for existing databases
        const migrate = this.#db.transaction(() => {
            const jobColumns = this.#db.pragma('table_info(queue_jobs)');
            if (!jobColumns.some(column => column.name === 'delay_between_requests_ms')) {
                this.#db.exec(`ALTER TABLE queue_jobs ADD COLUMN delay_between_requests_ms INTEGER NOT NULL DEFAULT ${DEFAULT_DELAY_BETWEEN_REQUESTS_MS}`);
            }
            if (!jobColumns.some(column => column.name === 'max_failures')) {
                this.#db.exec(`ALTER TABLE queue_jobs ADD COLUMN max_failures INTEGER DEFAULT ${DEFAULT_MAX_FAILURES}`);
            }
            if (!jobColumns.some(column => column.name === 'max_failure_status_codes')) {
                this.#db.exec('ALTER TABLE queue_jobs ADD COLUMN max_failure_status_codes TEXT');
            }
            if (!jobColumns.some(column => column.name === 'next_run_at')) {
                this.#db.exec('ALTER TABLE queue_jobs ADD COLUMN next_run_at INTEGER NOT NULL DEFAULT 0');
            }

            const itemColumns = this.#db.pragma('table_info(queue_items)');
            if (!itemColumns.some(column => column.name === 'valid_status_codes')) {
                this.#db.exec(`ALTER TABLE queue_items ADD COLUMN valid_status_codes TEXT NOT NULL DEFAULT '[200]'`);
                if (itemColumns.some(column => column.name === 'expected_status')) {
                    this.#db.exec(`UPDATE queue_items SET valid_status_codes = '[' || expected_status || ']' WHERE typeof(expected_status) = 'integer'`);
                }
            }
        });
        migrate();
    }

    /**
     * @param {{ testName: string, sourceUrl: string, items: Array<{ url: string, domain: string, validStatusCodes?: number|string|Array<number|string>, method?: string }>, maxAttempts?: number, delayBetweenRequestsMs?: number, maxFailures?: number|null, maxFailureStatusCodes?: number|string|Array<number|string>|null }} job
     * @returns {Promise<{ jobId: number|null, enqueued: number, skipped: boolean }>}
     */
    async enqueueJob$({
        testName,
        sourceUrl,
        items,
        maxAttempts = DEFAULT_MAX_ATTEMPTS,
        delayBetweenRequestsMs = DEFAULT_DELAY_BETWEEN_REQUESTS_MS,
        maxFailures = DEFAULT_MAX_FAILURES,
        maxFailureStatusCodes = null
    }) {
        const normalizedDelayBetweenRequestsMs = normalizeDelayBetweenRequestsMs(delayBetweenRequestsMs);
        const normalizedMaxAttempts = normalizeMaxAttempts(maxAttempts);
        const normalizedMaxFailures = normalizeMaxFailures(maxFailures);
        const normalizedMaxFailureStatusCodes = normalizeStatusCodePatterns(maxFailureStatusCodes, {
            defaultValue: null,
            optionName: 'maxFailureStatusCodes'
        });

        const tx = this.#db.transaction(() => {
            const seen = new Set();
            const uniqueItems = [];
            for (const item of items) {
                if (!item || !item.url || seen.has(item.url)) continue;
                seen.add(item.url);
                uniqueItems.push(item);
            }

            if (uniqueItems.length === 0) {
                return { jobId: null, enqueued: 0, skipped: true };
            }

            const existing = this.#db
                .prepare(`SELECT 1 FROM queue_jobs WHERE test_name = ? AND status IN ('pending', 'running') LIMIT 1`)
                .get(testName);

            if (existing) {
                return { jobId: null, enqueued: 0, skipped: true };
            }

            const insertJob = this.#db.prepare(`
                INSERT INTO queue_jobs (
                    test_name, source_url, status, total_count,
                    delay_between_requests_ms, max_failures, max_failure_status_codes, next_run_at, created_at
                )
                VALUES (?, ?, 'pending', ?, ?, ?, ?, 0, ?)
            `);
            const jobResult = insertJob.run(
                testName,
                sourceUrl,
                uniqueItems.length,
                normalizedDelayBetweenRequestsMs,
                normalizedMaxFailures,
                normalizedMaxFailureStatusCodes ? JSON.stringify(normalizedMaxFailureStatusCodes) : null,
                Date.now()
            );
            const jobId = Number(jobResult.lastInsertRowid);

            const insertItem = this.#db.prepare(`
                INSERT INTO queue_items (
                    job_id, url, domain, valid_status_codes, method,
                    status, attempts, max_attempts, next_attempt_at
                )
                VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, 0)
            `);

            for (const item of uniqueItems) {
                const validStatusCodes = normalizeStatusCodePatterns(item.validStatusCodes, {
                    defaultValue: [200],
                    optionName: 'validStatusCodes'
                });
                insertItem.run(
                    jobId,
                    item.url,
                    item.domain,
                    JSON.stringify(validStatusCodes),
                    item.method ?? 'GET',
                    normalizedMaxAttempts
                );
            }

            return { jobId, enqueued: uniqueItems.length, skipped: false };
        });

        return tx();
    }

    /**
     * @returns {Promise<number>}
     */
    async resetStaleInProgress$() {
        const result = this.#db
            .prepare(`UPDATE queue_items SET status = 'pending' WHERE status = 'in_progress'`)
            .run();
        return result.changes;
    }

    /**
     * Finalizes any active jobs that already have zero remaining items or have
     * reached their maxFailures threshold (e.g. after a crash right before tryCompleteJob$).
     *
     * @returns {Promise<Array<{ id: number, testName: string, sourceUrl: string, totalCount: number, passedCount: number, failedCount: number, skippedCount: number, stoppedEarly: boolean, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }>>}
     */
    async completeOrphanedJobs$() {
        const activeJobs = this.#db
            .prepare(`SELECT id FROM queue_jobs WHERE status IN ('pending', 'running') ORDER BY id ASC`)
            .all();

        const summaries = [];
        for (const job of activeJobs) {
            const summary = await this.tryCompleteJob$(job.id);
            if (summary) {
                summaries.push(summary);
            }
        }
        return summaries;
    }

    /**
     * @param {string[]} [excludedDomains]
     * @returns {Promise<{ id: number, jobId: number, url: string, domain: string, validStatusCodes: Array<number|string>, method: string, attempts: number, maxAttempts: number, delayBetweenRequestsMs: number }|null>}
     */
    async claimNextItem$(excludedDomains = []) {
        const tx = this.#db.transaction(() => {
            const nowMs = Date.now();
            let row;

            if (excludedDomains.length > 0) {
                const placeholders = excludedDomains.map(() => '?').join(', ');
                row = this.#db.prepare(`
                    SELECT
                        qi.id,
                        qi.job_id,
                        qi.url,
                        qi.domain,
                        qi.valid_status_codes,
                        qi.method,
                        qi.attempts,
                        qi.max_attempts,
                        qj.delay_between_requests_ms
                    FROM queue_items qi
                    JOIN queue_jobs qj ON qj.id = qi.job_id
                    WHERE qi.status = 'pending'
                      AND qi.next_attempt_at <= ?
                      AND qj.next_run_at <= ?
                      AND qi.domain NOT IN (${placeholders})
                    ORDER BY qi.id ASC
                    LIMIT 1
                `).get(nowMs, nowMs, ...excludedDomains);
            } else {
                row = this.#db.prepare(`
                    SELECT
                        qi.id,
                        qi.job_id,
                        qi.url,
                        qi.domain,
                        qi.valid_status_codes,
                        qi.method,
                        qi.attempts,
                        qi.max_attempts,
                        qj.delay_between_requests_ms
                    FROM queue_items qi
                    JOIN queue_jobs qj ON qj.id = qi.job_id
                    WHERE qi.status = 'pending'
                      AND qi.next_attempt_at <= ?
                      AND qj.next_run_at <= ?
                    ORDER BY qi.id ASC
                    LIMIT 1
                `).get(nowMs, nowMs);
            }

            if (!row) {
                return null;
            }

            this.#db.prepare(`UPDATE queue_items SET status = 'in_progress' WHERE id = ?`).run(row.id);
            this.#db.prepare(`UPDATE queue_jobs SET status = 'running', next_run_at = ? WHERE id = ?`).run(
                nowMs + row.delay_between_requests_ms,
                row.job_id
            );

            return {
                id: row.id,
                jobId: row.job_id,
                url: row.url,
                domain: row.domain,
                validStatusCodes: JSON.parse(row.valid_status_codes),
                method: row.method,
                attempts: row.attempts,
                maxAttempts: row.max_attempts,
                delayBetweenRequestsMs: row.delay_between_requests_ms
            };
        });

        return tx();
    }

    /**
     * @param {number} itemId
     * @param {{ httpStatus: number }} result
     * @returns {Promise<void>}
     */
    async completeItem$(itemId, { httpStatus }) {
        const tx = this.#db.transaction(() => {
            const nowMs = Date.now();
            this.#db.prepare(`
                UPDATE queue_items
                SET status = 'passed',
                    attempts = attempts + 1,
                    http_status = ?,
                    error_message = NULL,
                    checked_at = ?
                WHERE id = ?
            `).run(httpStatus, nowMs, itemId);

            this.#db.prepare(`
                UPDATE queue_jobs
                SET next_run_at = ? + delay_between_requests_ms
                WHERE id = (SELECT job_id FROM queue_items WHERE id = ?)
            `).run(nowMs, itemId);
        });

        tx();
    }

    /**
     * @param {number} itemId
     * @param {{ httpStatus?: number|null, errorMessage: string, retryDelayMs?: number }} result
     * @returns {Promise<{ finalStatus: 'pending'|'failed', attempts: number }|null>}
     */
    async failOrRetryItem$(itemId, { httpStatus = null, errorMessage, retryDelayMs = 5000 }) {
        const tx = this.#db.transaction(() => {
            const row = this.#db
                .prepare(`SELECT job_id, attempts, max_attempts FROM queue_items WHERE id = ?`)
                .get(itemId);

            if (!row) {
                return null;
            }

            const nextAttempts = row.attempts + 1;
            const nowMs = Date.now();
            let result;

            if (nextAttempts < row.max_attempts) {
                this.#db.prepare(`
                    UPDATE queue_items
                    SET status = 'pending',
                        attempts = ?,
                        next_attempt_at = ?,
                        http_status = ?,
                        error_message = ?
                    WHERE id = ?
                `).run(nextAttempts, nowMs + retryDelayMs, httpStatus, errorMessage, itemId);
                result = { finalStatus: 'pending', attempts: nextAttempts };
            } else {
                this.#db.prepare(`
                    UPDATE queue_items
                    SET status = 'failed',
                        attempts = ?,
                        http_status = ?,
                        error_message = ?,
                        checked_at = ?
                    WHERE id = ?
                `).run(nextAttempts, httpStatus, errorMessage, nowMs, itemId);
                result = { finalStatus: 'failed', attempts: nextAttempts };
            }

            this.#db.prepare(`
                UPDATE queue_jobs
                SET next_run_at = ? + delay_between_requests_ms
                WHERE id = ?
            `).run(nowMs, row.job_id);

            return result;
        });

        return tx();
    }

    /**
     * @param {number} jobId
     * @returns {Promise<{ id: number, testName: string, sourceUrl: string, totalCount: number, passedCount: number, failedCount: number, skippedCount: number, stoppedEarly: boolean, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }|null>}
     */
    async tryCompleteJob$(jobId) {
        const tx = this.#db.transaction(() => {
            const job = this.#db
                .prepare(`SELECT id, test_name, source_url, total_count, max_failures, max_failure_status_codes FROM queue_jobs WHERE id = ? AND status != 'done'`)
                .get(jobId);

            if (!job) {
                return null;
            }

            const failedRows = this.#db
                .prepare(`
                    SELECT url, http_status, error_message, attempts
                    FROM queue_items
                    WHERE job_id = ? AND status = 'failed'
                    ORDER BY id ASC
                `)
                .all(jobId);

            const maxFailureStatusCodes = job.max_failure_status_codes
                ? JSON.parse(job.max_failure_status_codes)
                : null;

            const thresholdFailureCount = maxFailureStatusCodes === null
                ? failedRows.length
                : failedRows.filter(row => matchesStatusCode(row.http_status, maxFailureStatusCodes)).length;

            if (job.max_failures !== null && job.max_failures > 0 && thresholdFailureCount >= job.max_failures) {
                this.#db
                    .prepare(`UPDATE queue_items SET status = 'skipped' WHERE job_id = ? AND status = 'pending'`)
                    .run(jobId);
            }

            const remaining = this.#db
                .prepare(`SELECT COUNT(*) AS count FROM queue_items WHERE job_id = ? AND status IN ('pending', 'in_progress')`)
                .get(jobId);

            if (remaining.count > 0) {
                return null;
            }

            this.#db
                .prepare(`UPDATE queue_jobs SET status = 'done', completed_at = ? WHERE id = ?`)
                .run(Date.now(), jobId);

            const passedRow = this.#db
                .prepare(`SELECT COUNT(*) AS count FROM queue_items WHERE job_id = ? AND status = 'passed'`)
                .get(jobId);

            const skippedRow = this.#db
                .prepare(`SELECT COUNT(*) AS count FROM queue_items WHERE job_id = ? AND status = 'skipped'`)
                .get(jobId);

            return {
                id: job.id,
                testName: job.test_name,
                sourceUrl: job.source_url,
                totalCount: job.total_count,
                passedCount: passedRow.count,
                failedCount: failedRows.length,
                skippedCount: skippedRow.count,
                stoppedEarly: skippedRow.count > 0,
                maxFailures: job.max_failures,
                maxFailureStatusCodes,
                failedItems: failedRows.map(row => ({
                    url: row.url,
                    httpStatus: row.http_status,
                    errorMessage: row.error_message,
                    attempts: row.attempts
                }))
            };
        });

        return tx();
    }

    /**
     * @param {number} maxAgeMs
     * @returns {Promise<number>}
     */
    async pruneCompletedJobs$(maxAgeMs) {
        const tx = this.#db.transaction(() => {
            const cutoff = Date.now() - maxAgeMs;
            const jobs = this.#db
                .prepare(`SELECT id FROM queue_jobs WHERE status = 'done' AND completed_at <= ?`)
                .all(cutoff);

            if (jobs.length === 0) {
                return 0;
            }

            const deleteItems = this.#db.prepare(`DELETE FROM queue_items WHERE job_id = ?`);
            const deleteJob = this.#db.prepare(`DELETE FROM queue_jobs WHERE id = ?`);

            for (const job of jobs) {
                deleteItems.run(job.id);
                deleteJob.run(job.id);
            }

            return jobs.length;
        });

        return tx();
    }

    /**
     * @param {number} jobId
     * @returns {{ passedCount: number, failedCount: number, inProgressCount: number, pendingCount: number, skippedCount: number }}
     */
    #getStatusCounts(jobId) {
        const rows = this.#db
            .prepare(`SELECT status, COUNT(*) AS count FROM queue_items WHERE job_id = ? GROUP BY status`)
            .all(jobId);

        const counts = {
            passedCount: 0,
            failedCount: 0,
            inProgressCount: 0,
            pendingCount: 0,
            skippedCount: 0
        };

        for (const row of rows) {
            if (row.status === 'passed') counts.passedCount = row.count;
            else if (row.status === 'failed') counts.failedCount = row.count;
            else if (row.status === 'in_progress') counts.inProgressCount = row.count;
            else if (row.status === 'pending') counts.pendingCount = row.count;
            else if (row.status === 'skipped') counts.skippedCount = row.count;
        }

        return counts;
    }

    /**
     * @param {number} jobId
     * @returns {Promise<{ id: number, testName: string, status: string, totalCount: number, passedCount: number, failedCount: number, inProgressCount: number, pendingCount: number, skippedCount: number }|null>}
     */
    async getJobProgress$(jobId) {
        const job = this.#db
            .prepare(`SELECT id, test_name, status, total_count FROM queue_jobs WHERE id = ?`)
            .get(jobId);

        if (!job) {
            return null;
        }

        return {
            id: job.id,
            testName: job.test_name,
            status: job.status,
            totalCount: job.total_count,
            ...this.#getStatusCounts(job.id)
        };
    }

    /**
     * @param {number} [limit=10]
     * @returns {Promise<Array<{ id: number, testName: string, sourceUrl: string, status: string, totalCount: number, delayBetweenRequestsMs: number, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, nextRunAt: number, createdAt: number, completedAt: number|null, passedCount: number, failedCount: number, inProgressCount: number, pendingCount: number, skippedCount: number, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }>>}
     */
    async listJobsStatus$(limit = 10) {
        const jobs = this.#db
            .prepare(`
                SELECT
                    id, test_name, source_url, status, total_count,
                    delay_between_requests_ms, max_failures, max_failure_status_codes,
                    next_run_at, created_at, completed_at
                FROM queue_jobs
                ORDER BY id DESC
                LIMIT ?
            `)
            .all(limit);

        const failedStmt = this.#db.prepare(`
            SELECT url, http_status, error_message, attempts
            FROM queue_items
            WHERE job_id = ? AND status = 'failed'
            ORDER BY id ASC
            LIMIT 10
        `);

        return jobs.map(job => {
            const counts = this.#getStatusCounts(job.id);
            const failedRows = counts.failedCount > 0 ? failedStmt.all(job.id) : [];

            return {
                id: job.id,
                testName: job.test_name,
                sourceUrl: job.source_url,
                status: job.status,
                totalCount: job.total_count,
                delayBetweenRequestsMs: job.delay_between_requests_ms,
                maxFailures: job.max_failures,
                maxFailureStatusCodes: job.max_failure_status_codes
                    ? JSON.parse(job.max_failure_status_codes)
                    : null,
                nextRunAt: job.next_run_at,
                createdAt: job.created_at,
                completedAt: job.completed_at,
                ...counts,
                failedItems: failedRows.map(row => ({
                    url: row.url,
                    httpStatus: row.http_status,
                    errorMessage: row.error_message,
                    attempts: row.attempts
                }))
            };
        });
    }
}
