import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import Storage from '../Storage.js';
import SqliteQueueStore from './SqliteQueueStore.js';

describe('SqliteQueueStore', () => {
    let storage;
    let queueStore;

    beforeEach(async () => {
        storage = new Storage(':memory:');
        await storage.init$();
        queueStore = new SqliteQueueStore(storage.getDb());
        await queueStore.init$();
    });

    afterEach(async () => {
        await storage.close$();
    });

    it('throws when initialized without a database instance', () => {
        assert.throws(() => new SqliteQueueStore(null), /SQLite database instance is required/);
    });

    it('enqueues deduplicated items and skips duplicate active jobs for the same testName', async () => {
        const first = await queueStore.enqueueJob$({
            testName: 'sitemap-links',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [
                { url: 'https://example.com/a', domain: 'example.com' },
                { url: 'https://example.com/a', domain: 'example.com' },
                { url: 'https://example.com/b', domain: 'example.com' }
            ]
        });

        assert.equal(first.skipped, false);
        assert.equal(first.enqueued, 2);
        assert.ok(typeof first.jobId === 'number');

        const second = await queueStore.enqueueJob$({
            testName: 'sitemap-links',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [{ url: 'https://example.com/c', domain: 'example.com' }]
        });

        assert.deepEqual(second, { jobId: null, enqueued: 0, skipped: true });
    });

    it('skips enqueueing when item list is empty', async () => {
        const result = await queueStore.enqueueJob$({
            testName: 'empty-job',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: []
        });

        assert.deepEqual(result, { jobId: null, enqueued: 0, skipped: true });
    });

    it('claims items respecting excludedDomains and resets stale in_progress items', async () => {
        await queueStore.enqueueJob$({
            testName: 'multi-domain',
            sourceUrl: 'https://a.example/sitemap.xml',
            items: [
                { url: 'https://a.example/1', domain: 'a.example' },
                { url: 'https://b.example/1', domain: 'b.example' }
            ],
            delayBetweenRequestsMs: 0
        });

        const claimedB = await queueStore.claimNextItem$(['a.example']);
        assert.equal(claimedB.url, 'https://b.example/1');

        const none = await queueStore.claimNextItem$(['a.example']);
        assert.equal(none, null);

        const resetCount = await queueStore.resetStaleInProgress$();
        assert.equal(resetCount, 1);

        const claimedA = await queueStore.claimNextItem$([]);
        assert.equal(claimedA.url, 'https://a.example/1');
        assert.deepEqual(claimedA.validStatusCodes, [200]);
        assert.equal(claimedA.method, 'GET');
        assert.equal(claimedA.delayBetweenRequestsMs, 0);
    });

    it('retries failed items before marking them failed and completes job once', async () => {
        const { jobId } = await queueStore.enqueueJob$({
            testName: 'retry-job',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [
                { url: 'https://example.com/ok', domain: 'example.com' },
                { url: 'https://example.com/bad', domain: 'example.com' }
            ],
            maxAttempts: 2,
            delayBetweenRequestsMs: 0
        });

        const okItem = await queueStore.claimNextItem$();
        await queueStore.completeItem$(okItem.id, { httpStatus: 200 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        const badAttempt1 = await queueStore.claimNextItem$();
        assert.equal(badAttempt1.url, 'https://example.com/bad');
        const retryResult = await queueStore.failOrRetryItem$(badAttempt1.id, {
            httpStatus: 500,
            errorMessage: 'Expected HTTP 200, got 500',
            retryDelayMs: 0
        });
        assert.deepEqual(retryResult, { finalStatus: 'pending', attempts: 1 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        const badAttempt2 = await queueStore.claimNextItem$();
        assert.equal(badAttempt2.id, badAttempt1.id);
        const failResult = await queueStore.failOrRetryItem$(badAttempt2.id, {
            httpStatus: 404,
            errorMessage: 'Expected HTTP 200, got 404',
            retryDelayMs: 0
        });
        assert.deepEqual(failResult, { finalStatus: 'failed', attempts: 2 });

        const summary = await queueStore.tryCompleteJob$(jobId);
        assert.equal(summary.id, jobId);
        assert.equal(summary.testName, 'retry-job');
        assert.equal(summary.totalCount, 2);
        assert.equal(summary.passedCount, 1);
        assert.equal(summary.failedCount, 1);
        assert.equal(summary.skippedCount, 0);
        assert.equal(summary.stoppedEarly, false);
        assert.equal(summary.maxFailures, 5);
        assert.equal(summary.maxFailureStatusCodes, null);
        assert.deepEqual(summary.failedItems, [
            {
                url: 'https://example.com/bad',
                httpStatus: 404,
                errorMessage: 'Expected HTTP 200, got 404',
                attempts: 2
            }
        ]);

        // Second call returns null to guarantee single alert
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);
    });

    it('prunes completed jobs older than maxAgeMs', async () => {
        const { jobId } = await queueStore.enqueueJob$({
            testName: 'old-job',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [{ url: 'https://example.com/1', domain: 'example.com' }]
        });

        const item = await queueStore.claimNextItem$();
        await queueStore.completeItem$(item.id, { httpStatus: 200 });
        await queueStore.tryCompleteJob$(jobId);

        assert.equal(await queueStore.pruneCompletedJobs$(60000), 0);
        assert.equal(await queueStore.pruneCompletedJobs$(0), 1);
    });

    it('persists multi-status validStatusCodes and defaults to [200]', async () => {
        await queueStore.enqueueJob$({
            testName: 'multi-status-job',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [
                { url: 'https://example.com/a', domain: 'example.com', validStatusCodes: [200, 301] },
                { url: 'https://example.com/b', domain: 'example.com' }
            ],
            delayBetweenRequestsMs: 0
        });

        const first = await queueStore.claimNextItem$();
        assert.deepEqual(first.validStatusCodes, [200, 301]);
        await queueStore.completeItem$(first.id, { httpStatus: 301 });

        const second = await queueStore.claimNextItem$();
        assert.deepEqual(second.validStatusCodes, [200]);
    });

    it('enforces per-job delayBetweenRequestsMs without blocking other jobs', async () => {
        await queueStore.enqueueJob$({
            testName: 'slow-job',
            sourceUrl: 'https://slow.example/sitemap.xml',
            items: [
                { url: 'https://slow.example/1', domain: 'slow.example' },
                { url: 'https://slow.example/2', domain: 'slow.example' }
            ],
            delayBetweenRequestsMs: 5000
        });

        await queueStore.enqueueJob$({
            testName: 'fast-job',
            sourceUrl: 'https://fast.example/sitemap.xml',
            items: [
                { url: 'https://fast.example/1', domain: 'fast.example' }
            ],
            delayBetweenRequestsMs: 0
        });

        const slow1 = await queueStore.claimNextItem$();
        assert.equal(slow1.url, 'https://slow.example/1');

        // slow-job is paced by next_run_at, so fast-job should be claimed immediately
        const fast1 = await queueStore.claimNextItem$();
        assert.equal(fast1.url, 'https://fast.example/1');

        // slow-job's second item is still waiting for its 5s delay
        assert.equal(await queueStore.claimNextItem$(), null);
    });

    it('migrates legacy queue tables with expected_status idempotently', async () => {
        const legacyDb = new Database(':memory:');
        try {
            legacyDb.exec(`
                CREATE TABLE queue_jobs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    test_name TEXT NOT NULL,
                    source_url TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    total_count INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    completed_at INTEGER
                );
                CREATE TABLE queue_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    job_id INTEGER NOT NULL,
                    url TEXT NOT NULL,
                    domain TEXT NOT NULL,
                    expected_status INTEGER NOT NULL DEFAULT 200,
                    method TEXT NOT NULL DEFAULT 'GET',
                    status TEXT NOT NULL DEFAULT 'pending',
                    attempts INTEGER NOT NULL DEFAULT 0,
                    max_attempts INTEGER NOT NULL DEFAULT 2,
                    next_attempt_at INTEGER NOT NULL DEFAULT 0,
                    http_status INTEGER,
                    error_message TEXT,
                    checked_at INTEGER
                );
                INSERT INTO queue_jobs (test_name, source_url, status, total_count, created_at)
                VALUES ('legacy-job', 'https://legacy.example/sitemap.xml', 'pending', 1, 1000);
                INSERT INTO queue_items (job_id, url, domain, expected_status, method, status, attempts, max_attempts, next_attempt_at)
                VALUES (1, 'https://legacy.example/page', 'legacy.example', 201, 'GET', 'pending', 0, 2, 0);
            `);

            const store = new SqliteQueueStore(legacyDb);
            await store.init$();
            // Idempotent re-init should not throw duplicate column errors
            await store.init$();

            const claimed = await store.claimNextItem$();
            assert.equal(claimed.url, 'https://legacy.example/page');
            assert.deepEqual(claimed.validStatusCodes, [201]);
            assert.equal(claimed.delayBetweenRequestsMs, 3000);

            const jobRow = legacyDb.prepare('SELECT max_failures, max_failure_status_codes FROM queue_jobs WHERE id = 1').get();
            assert.equal(jobRow.max_failures, 5);
            assert.equal(jobRow.max_failure_status_codes, null);
        } finally {
            legacyDb.close();
        }
    });

    it('stops early and skips remaining pending items when failedCount reaches maxFailures', async () => {
        const { jobId } = await queueStore.enqueueJob$({
            testName: 'early-stop-job',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [
                { url: 'https://example.com/1', domain: 'example.com' },
                { url: 'https://example.com/2', domain: 'example.com' },
                { url: 'https://example.com/3', domain: 'example.com' },
                { url: 'https://example.com/4', domain: 'example.com' }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0,
            maxFailures: 2
        });

        const item1 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(item1.id, { httpStatus: 502, errorMessage: 'Expected HTTP 200, got 502', retryDelayMs: 0 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        const item2 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(item2.id, { httpStatus: 503, errorMessage: 'Expected HTTP 200, got 503', retryDelayMs: 0 });

        const summary = await queueStore.tryCompleteJob$(jobId);
        assert.equal(summary.stoppedEarly, true);
        assert.equal(summary.maxFailures, 2);
        assert.equal(summary.passedCount, 0);
        assert.equal(summary.failedCount, 2);
        assert.equal(summary.skippedCount, 2);
        assert.equal(await queueStore.claimNextItem$(), null);
    });

    it('disables early stopping when maxFailures is 0 or null', async () => {
        for (const disabledValue of [0, null]) {
            const { jobId } = await queueStore.enqueueJob$({
                testName: `no-stop-${String(disabledValue)}`,
                sourceUrl: 'https://example.com/sitemap.xml',
                items: [
                    { url: 'https://example.com/1', domain: 'example.com' },
                    { url: 'https://example.com/2', domain: 'example.com' }
                ],
                maxAttempts: 1,
                delayBetweenRequestsMs: 0,
                maxFailures: disabledValue
            });

            const item1 = await queueStore.claimNextItem$();
            await queueStore.failOrRetryItem$(item1.id, { httpStatus: 500, errorMessage: '500', retryDelayMs: 0 });
            assert.equal(await queueStore.tryCompleteJob$(jobId), null);

            const item2 = await queueStore.claimNextItem$();
            await queueStore.failOrRetryItem$(item2.id, { httpStatus: 500, errorMessage: '500', retryDelayMs: 0 });
            const summary = await queueStore.tryCompleteJob$(jobId);
            assert.equal(summary.stoppedEarly, false);
            assert.equal(summary.maxFailures, null);
            assert.equal(summary.failedCount, 2);
            assert.equal(summary.skippedCount, 0);
        }
    });

    it('rejects invalid maxFailures values in enqueueJob$', async () => {
        for (const invalid of [-1, 1.5, '5']) {
            await assert.rejects(
                async () => {
                    await queueStore.enqueueJob$({
                        testName: 'bad-threshold',
                        sourceUrl: 'https://example.com/sitemap.xml',
                        items: [{ url: 'https://example.com/1', domain: 'example.com' }],
                        maxFailures: invalid
                    });
                },
                /maxFailures/
            );
        }
    });

    it('counts only matching maxFailureStatusCodes (including 50x and 5xx) toward early stop', async () => {
        const { jobId } = await queueStore.enqueueJob$({
            testName: 'filtered-50x-job',
            sourceUrl: 'https://example.com/sitemap.xml',
            items: [
                { url: 'https://example.com/1', domain: 'example.com' },
                { url: 'https://example.com/2', domain: 'example.com' },
                { url: 'https://example.com/3', domain: 'example.com' },
                { url: 'https://example.com/4', domain: 'example.com' },
                { url: 'https://example.com/5', domain: 'example.com' },
                { url: 'https://example.com/6', domain: 'example.com' }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0,
            maxFailures: 2,
            maxFailureStatusCodes: ['50x']
        });

        // 404, 522, and network error (null) should NOT trip ['50x'] threshold
        const i1 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(i1.id, { httpStatus: 404, errorMessage: '404', retryDelayMs: 0 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        const i2 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(i2.id, { httpStatus: 522, errorMessage: '522', retryDelayMs: 0 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        const i3 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(i3.id, { httpStatus: null, errorMessage: 'timeout', retryDelayMs: 0 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        // First 50x failure (502)
        const i4 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(i4.id, { httpStatus: 502, errorMessage: '502', retryDelayMs: 0 });
        assert.equal(await queueStore.tryCompleteJob$(jobId), null);

        // Second 50x failure (503) trips early stop and skips item 6
        const i5 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(i5.id, { httpStatus: 503, errorMessage: '503', retryDelayMs: 0 });

        const summary = await queueStore.tryCompleteJob$(jobId);
        assert.equal(summary.stoppedEarly, true);
        assert.equal(summary.maxFailures, 2);
        assert.deepEqual(summary.maxFailureStatusCodes, ['50x']);
        assert.equal(summary.failedCount, 5);
        assert.equal(summary.skippedCount, 1);
    });

    it('returns live progress counts from getJobProgress$ and lists recent jobs', async () => {
        assert.equal(await queueStore.getJobProgress$(999), null);

        const { jobId: job1 } = await queueStore.enqueueJob$({
            testName: 'job-one',
            sourceUrl: 'https://example.com/sitemap1.xml',
            items: [
                { url: 'https://example.com/1', domain: 'example.com' },
                { url: 'https://example.com/2', domain: 'example.com' },
                { url: 'https://example.com/3', domain: 'example.com' }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0
        });

        const item1 = await queueStore.claimNextItem$();
        await queueStore.completeItem$(item1.id, { httpStatus: 200 });

        const item2 = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(item2.id, { httpStatus: 404, errorMessage: 'Expected HTTP 200, got 404', retryDelayMs: 0 });

        await queueStore.claimNextItem$(); // left in_progress

        const progress = await queueStore.getJobProgress$(job1);
        assert.deepEqual(progress, {
            id: job1,
            testName: 'job-one',
            status: 'running',
            totalCount: 3,
            passedCount: 1,
            failedCount: 1,
            inProgressCount: 1,
            pendingCount: 0,
            skippedCount: 0
        });

        const { jobId: job2 } = await queueStore.enqueueJob$({
            testName: 'job-two',
            sourceUrl: 'https://example.com/sitemap2.xml',
            items: [{ url: 'https://example.com/ok', domain: 'example.com' }],
            delayBetweenRequestsMs: 3000
        });

        const list = await queueStore.listJobsStatus$(5);
        assert.equal(list.length, 2);
        assert.equal(list[0].id, job2);
        assert.equal(list[0].pendingCount, 1);
        assert.equal(list[0].failedItems.length, 0);

        assert.equal(list[1].id, job1);
        assert.equal(list[1].passedCount, 1);
        assert.equal(list[1].failedCount, 1);
        assert.equal(list[1].inProgressCount, 1);
        assert.equal(list[1].failedItems.length, 1);
        assert.equal(list[1].failedItems[0].url, item2.url);
    });

    it('finalizes orphaned jobs and threshold-exceeded jobs via completeOrphanedJobs$', async () => {
        // 1. Orphaned job with 0 remaining items (crash right after last failure)
        const { jobId: doneOrphanId } = await queueStore.enqueueJob$({
            testName: 'done-orphan',
            sourceUrl: 'https://example.com/s1.xml',
            items: [{ url: 'https://example.com/bad', domain: 'example.com' }],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0
        });
        const doneItem = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(doneItem.id, { httpStatus: 500, errorMessage: 'Expected HTTP 200, got 500', retryDelayMs: 0 });

        // 2. Job that reached maxFailures threshold right before crash (pending item left)
        const { jobId: thresholdOrphanId } = await queueStore.enqueueJob$({
            testName: 'threshold-orphan',
            sourceUrl: 'https://example.com/s2.xml',
            items: [
                { url: 'https://example.com/f1', domain: 'example.com' },
                { url: 'https://example.com/p2', domain: 'example.com' }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0,
            maxFailures: 1
        });
        const thresholdItem = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(thresholdItem.id, { httpStatus: 502, errorMessage: 'Expected HTTP 200, got 502', retryDelayMs: 0 });

        // 3. Active job below threshold with pending items left (should stay active)
        const { jobId: activeJobId } = await queueStore.enqueueJob$({
            testName: 'still-active',
            sourceUrl: 'https://example.com/s3.xml',
            items: [{ url: 'https://example.com/pending', domain: 'example.com' }],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0,
            maxFailures: 5
        });

        const summaries = await queueStore.completeOrphanedJobs$();
        assert.equal(summaries.length, 2);

        const doneSummary = summaries.find(s => s.id === doneOrphanId);
        assert.equal(doneSummary.failedCount, 1);
        assert.equal(doneSummary.stoppedEarly, false);

        const thresholdSummary = summaries.find(s => s.id === thresholdOrphanId);
        assert.equal(thresholdSummary.failedCount, 1);
        assert.equal(thresholdSummary.skippedCount, 1);
        assert.equal(thresholdSummary.stoppedEarly, true);

        const activeProgress = await queueStore.getJobProgress$(activeJobId);
        assert.equal(activeProgress.status, 'pending');
        assert.equal(activeProgress.pendingCount, 1);
    });
});
