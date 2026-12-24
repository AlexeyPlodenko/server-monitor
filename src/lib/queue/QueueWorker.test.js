import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import chalk from 'chalk';
import Storage from '../Storage.js';
import SqliteQueueStore from './SqliteQueueStore.js';
import QueueWorker from './QueueWorker.js';

describe('QueueWorker', () => {
    let server;
    let baseUrl;
    let hostname;
    let storage;
    let queueStore;
    let flakyHits;
    let seenMethods;

    before(async () => {
        flakyHits = 0;
        seenMethods = [];

        server = http.createServer((req, res) => {
            seenMethods.push({ url: req.url, method: req.method });

            if (req.url === '/ok') {
                res.writeHead(200, { 'content-type': 'text/html' });
                res.end('<html><body>OK body content</body></html>');
            } else if (req.url === '/redirect') {
                res.writeHead(301, { location: '/ok' });
                res.end();
            } else if (req.url === '/created') {
                res.writeHead(204);
                res.end();
            } else if (req.url.startsWith('/not-found/')) {
                res.writeHead(404, { 'content-type': 'text/plain' });
                res.end('Not Found');
            } else if (req.url === '/not-found') {
                res.writeHead(404, { 'content-type': 'text/plain' });
                res.end('Not Found');
            } else if (req.url.startsWith('/outage/')) {
                res.writeHead(502, { 'content-type': 'text/plain' });
                res.end('Bad Gateway');
            } else if (req.url === '/flaky') {
                flakyHits += 1;
                if (flakyHits === 1) {
                    res.writeHead(502);
                    res.end('Bad Gateway');
                } else {
                    res.writeHead(200);
                    res.end('Recovered');
                }
            } else {
                res.writeHead(404);
                res.end();
            }
        });

        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        hostname = new URL(baseUrl).hostname;
    });

    after(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    beforeEach(async () => {
        flakyHits = 0;
        seenMethods = [];
        storage = new Storage(':memory:');
        await storage.init$();
        queueStore = new SqliteQueueStore(storage.getDb());
        await queueStore.init$();
    });

    afterEach(async () => {
        await storage.close$();
    });

    it('processes links using GET, retries transient errors, and reports persistent failures once', async () => {
        const failedNotifications = [];
        const lastRunByDomain = new Map();

        await queueStore.enqueueJob$({
            testName: 'site sitemap links',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/ok`, domain: hostname },
                { url: `${baseUrl}/flaky`, domain: hostname },
                { url: `${baseUrl}/redirect`, domain: hostname },
                { url: `${baseUrl}/not-found`, domain: hostname }
            ],
            maxAttempts: 2,
            delayBetweenRequestsMs: 0
        });

        const worker = new QueueWorker({
            queueStore,
            lastRunByDomain,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0,
            retryDelayMs: 0,
            requestTimeoutMs: 5000
        });

        while (await worker.tick$()) {
            // Drain all items and retries
        }

        assert.ok(seenMethods.every(entry => entry.method === 'GET'));
        assert.equal(flakyHits, 2);
        assert.equal(failedNotifications.length, 1);

        const { summary, message } = failedNotifications[0];
        assert.equal(summary.totalCount, 4);
        assert.equal(summary.passedCount, 2);
        assert.equal(summary.failedCount, 2);
        assert.match(message, /2 of 4 sitemap links failed:/);
        assert.match(message, /\/redirect \(Expected HTTP 200, got 301\)/);
        assert.match(message, /\/not-found \(Expected HTTP 200, got 404\)/);
    });

    it('respects same-domain cooldown in shared lastRunByDomain map', async () => {
        const lastRunByDomain = new Map([[hostname, Date.now()]]);

        await queueStore.enqueueJob$({
            testName: 'cooldown-job',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [{ url: `${baseUrl}/ok`, domain: hostname }]
        });

        const worker = new QueueWorker({
            queueStore,
            lastRunByDomain,
            getSameDomainDelayMs: () => 60000
        });

        const processed = await worker.tick$();
        assert.equal(processed, false);
        assert.equal(seenMethods.length, 0);
    });

    it('truncates failure messages beyond maxFailures', () => {
        const failedItems = Array.from({ length: 12 }, (_, idx) => ({
            url: `https://example.com/page-${idx + 1}`,
            httpStatus: 404,
            errorMessage: 'Expected HTTP 200, got 404',
            attempts: 2
        }));

        const message = QueueWorker.formatFailureMessage({
            testName: 'Example sitemap links',
            sourceUrl: 'https://example.com/sitemap.xml',
            totalCount: 20,
            failedCount: 12,
            failedItems
        }, 10);

        assert.match(message, /12 of 20 sitemap links failed \(showing first 10\):/);
        assert.match(message, /page-10/);
        assert.doesNotMatch(message, /page-11/);
        assert.match(message, /\.\.\.and 2 more failing URLs\./);
    });

    it('does not alert when all queued links pass', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'all-good',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [{ url: `${baseUrl}/ok`, domain: hostname }]
        });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0
        });

        assert.equal(await worker.tick$(), true);
        assert.equal(await worker.tick$(), false);
        assert.equal(failedNotifications.length, 0);
    });

    it('accepts any status code in validStatusCodes and formats mismatch list', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'multi-status',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/ok`, domain: hostname, validStatusCodes: [200, 301] },
                { url: `${baseUrl}/redirect`, domain: hostname, validStatusCodes: [200, 301] },
                { url: `${baseUrl}/not-found`, domain: hostname, validStatusCodes: [200, 301] }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0
        });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0
        });

        while (await worker.tick$()) {
            // Drain all items
        }

        assert.equal(failedNotifications.length, 1);
        assert.equal(failedNotifications[0].summary.passedCount, 2);
        assert.equal(failedNotifications[0].summary.failedCount, 1);
        assert.match(failedNotifications[0].message, /\/not-found \(Expected HTTP 200, 301, got 404\)/);
    });

    it('enforces per-job delayBetweenRequestsMs even when sameDomainDelayMs is 0', async () => {
        await queueStore.enqueueJob$({
            testName: 'paced-job',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/ok`, domain: hostname },
                { url: `${baseUrl}/redirect`, domain: hostname }
            ],
            delayBetweenRequestsMs: 5000
        });

        const worker = new QueueWorker({
            queueStore,
            getSameDomainDelayMs: () => 0
        });

        assert.equal(await worker.tick$(), true);
        assert.equal(await worker.tick$(), false);
    });

    it('stops a 5xx outage scan early once maxFailures is reached and alerts immediately', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'outage-sitemap',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: Array.from({ length: 5 }, (_, idx) => ({
                url: `${baseUrl}/outage/${idx + 1}`,
                domain: hostname
            })),
            maxAttempts: 2,
            delayBetweenRequestsMs: 0,
            maxFailures: 2
        });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0,
            retryDelayMs: 0
        });

        while (await worker.tick$()) {
            // Drain until early stop
        }

        const requestedUrls = new Set(seenMethods.map(entry => entry.url));
        assert.equal(requestedUrls.size, 2);
        assert.equal(failedNotifications.length, 1);

        const { summary, message } = failedNotifications[0];
        assert.equal(summary.stoppedEarly, true);
        assert.equal(summary.failedCount, 2);
        assert.equal(summary.skippedCount, 3);
        assert.equal(summary.passedCount, 0);
        assert.match(message, /Stopped early after reaching failure threshold \(2\): 2 failed, 0 passed, 3 skipped of 5 sitemap links:/);
    });

    it('supports wildcard validStatusCodes (e.g. 20x)', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'wildcard-valid',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/ok`, domain: hostname, validStatusCodes: ['20x'] },
                { url: `${baseUrl}/created`, domain: hostname, validStatusCodes: ['20x'] },
                { url: `${baseUrl}/not-found`, domain: hostname, validStatusCodes: ['20x'] }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0
        });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0
        });

        while (await worker.tick$()) {
            // Drain all items
        }

        assert.equal(failedNotifications.length, 1);
        assert.equal(failedNotifications[0].summary.passedCount, 2);
        assert.equal(failedNotifications[0].summary.failedCount, 1);
        assert.match(failedNotifications[0].message, /\/not-found \(Expected HTTP 20x, got 404\)/);
    });

    it('stops early only when failures match maxFailureStatusCodes (5xx vs 404)', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'filtered-5xx-outage',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/not-found/1`, domain: hostname },
                { url: `${baseUrl}/outage/1`, domain: hostname },
                { url: `${baseUrl}/outage/2`, domain: hostname },
                { url: `${baseUrl}/outage/3`, domain: hostname }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0,
            maxFailures: 2,
            maxFailureStatusCodes: ['5xx']
        });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0
        });

        while (await worker.tick$()) {
            // Drain until early stop
        }

        assert.equal(seenMethods.length, 3);
        assert.equal(failedNotifications.length, 1);
        assert.equal(failedNotifications[0].summary.stoppedEarly, true);
        assert.equal(failedNotifications[0].summary.failedCount, 3);
        assert.equal(failedNotifications[0].summary.skippedCount, 1);
        assert.match(
            failedNotifications[0].message,
            /Stopped early after reaching failure threshold \(2 matching 5xx\): 3 failed, 0 passed, 1 skipped of 4 sitemap links:/
        );
    });

    it('does not stop early when 404s do not match maxFailureStatusCodes (50x)', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'unmatched-404s',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/not-found/1`, domain: hostname },
                { url: `${baseUrl}/not-found/2`, domain: hostname },
                { url: `${baseUrl}/not-found/3`, domain: hostname }
            ],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0,
            maxFailures: 2,
            maxFailureStatusCodes: ['50x']
        });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0
        });

        while (await worker.tick$()) {
            // Drain all items
        }

        assert.equal(seenMethods.length, 3);
        assert.equal(failedNotifications.length, 1);
        assert.equal(failedNotifications[0].summary.stoppedEarly, false);
        assert.equal(failedNotifications[0].summary.failedCount, 3);
        assert.equal(failedNotifications[0].summary.skippedCount, 0);
    });

    it('invokes onJobPassed when all queued links succeed and logs progress every N items', async () => {
        const passedSummaries = [];
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'all-pass-progress',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [
                { url: `${baseUrl}/ok`, domain: hostname },
                { url: `${baseUrl}/created`, domain: hostname, validStatusCodes: [204] }
            ],
            delayBetweenRequestsMs: 0
        });

        const worker = new QueueWorker({
            queueStore,
            onJobPassed: (summary) => passedSummaries.push(summary),
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0,
            progressLogEvery: 1
        });

        while (await worker.tick$()) {
            // Drain all items
        }

        assert.equal(failedNotifications.length, 0);
        assert.equal(passedSummaries.length, 1);
        assert.equal(passedSummaries[0].passedCount, 2);
        assert.equal(passedSummaries[0].totalCount, 2);
    });

    it('logs completion messages in green on success and red on failure or early stop', async () => {
        const prevLevel = chalk.level;
        const prevLog = console.log;
        const logged = [];
        chalk.level = 1;
        console.log = (...args) => logged.push(args.join(' '));

        try {
            // 1. Success (no onJobPassed callback) -> green
            await queueStore.enqueueJob$({
                testName: 'color-pass',
                sourceUrl: `${baseUrl}/sitemap.xml`,
                items: [{ url: `${baseUrl}/ok`, domain: hostname }],
                delayBetweenRequestsMs: 0
            });
            const passWorker = new QueueWorker({ queueStore, getSameDomainDelayMs: () => 0 });
            while (await passWorker.tick$()) {}

            // 2. Failure -> red
            await queueStore.enqueueJob$({
                testName: 'color-fail',
                sourceUrl: `${baseUrl}/sitemap.xml`,
                items: [{ url: `${baseUrl}/not-found`, domain: hostname }],
                maxAttempts: 1,
                delayBetweenRequestsMs: 0
            });
            const failWorker = new QueueWorker({ queueStore, getSameDomainDelayMs: () => 0 });
            while (await failWorker.tick$()) {}

            // 3. Early stop -> red
            await queueStore.enqueueJob$({
                testName: 'color-early-stop',
                sourceUrl: `${baseUrl}/sitemap.xml`,
                items: [
                    { url: `${baseUrl}/outage/1`, domain: hostname },
                    { url: `${baseUrl}/outage/2`, domain: hostname }
                ],
                maxAttempts: 1,
                delayBetweenRequestsMs: 0,
                maxFailures: 1
            });
            const stopWorker = new QueueWorker({ queueStore, getSameDomainDelayMs: () => 0 });
            while (await stopWorker.tick$()) {}
        } finally {
            chalk.level = prevLevel;
            console.log = prevLog;
        }

        const passLine = logged.find(line => line.includes('Queued job "color-pass" finished:'));
        const failLine = logged.find(line => line.includes('Queued job "color-fail" finished:'));
        const stopLine = logged.find(line => line.includes('Queued job "color-early-stop" stopped early'));

        assert.ok(passLine && passLine.includes('\u001b[32m'));
        assert.ok(failLine && failLine.includes('\u001b[31m'));
        assert.ok(stopLine && stopLine.includes('\u001b[31m'));
    });

    it('recovers in-progress items and completes jobs after abrupt crash/restart on SQLite file', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-queue-lifecycle-'));
        const dbPath = path.join(tmpDir, 'state.db');

        const s1 = new Storage(dbPath);
        await s1.init$();
        const q1 = new SqliteQueueStore(s1.getDb());
        await q1.init$();

        let s2 = null;
        let w2 = null;
        try {
            await q1.enqueueJob$({
                testName: 'crash-recovery-job',
                sourceUrl: `${baseUrl}/sitemap.xml`,
                items: [
                    { url: `${baseUrl}/ok`, domain: hostname },
                    { url: `${baseUrl}/not-found`, domain: hostname },
                    { url: `${baseUrl}/created`, domain: hostname, validStatusCodes: [204] }
                ],
                maxAttempts: 1,
                delayBetweenRequestsMs: 0
            });

            // Item #1 passes, item #2 is claimed and left in_progress when process crashes
            const item1 = await q1.claimNextItem$();
            await q1.completeItem$(item1.id, { httpStatus: 200 });
            const item2 = await q1.claimNextItem$();
            assert.equal(item2.url, `${baseUrl}/not-found`);

            // Simulate abrupt close without stop$()
            await s1.close$();

            // Restart with fresh Storage + QueueStore + QueueWorker on the same file
            s2 = new Storage(dbPath);
            await s2.init$();
            const q2 = new SqliteQueueStore(s2.getDb());
            await q2.init$();

            const failedNotifications = [];
            w2 = new QueueWorker({
                queueStore: q2,
                onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
                getSameDomainDelayMs: () => 0,
                tickIntervalMs: 50
            });

            await w2.start$();
            const deadline = Date.now() + 5000;
            while (failedNotifications.length === 0 && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            await w2.stop$();
            w2 = null;

            assert.equal(failedNotifications.length, 1);
            assert.equal(failedNotifications[0].summary.passedCount, 2);
            assert.equal(failedNotifications[0].summary.failedCount, 1);
            assert.equal(failedNotifications[0].summary.totalCount, 3);
            assert.match(failedNotifications[0].message, /\/not-found \(Expected HTTP 200, got 404\)/);
        } finally {
            if (w2) await w2.stop$();
            if (s2) await s2.close$();
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('emits onJobFailed on start$() for orphaned job whose last item failed before crash', async () => {
        const failedNotifications = [];

        await queueStore.enqueueJob$({
            testName: 'orphan-alert-job',
            sourceUrl: `${baseUrl}/sitemap.xml`,
            items: [{ url: `${baseUrl}/not-found`, domain: hostname }],
            maxAttempts: 1,
            delayBetweenRequestsMs: 0
        });
        const item = await queueStore.claimNextItem$();
        await queueStore.failOrRetryItem$(item.id, { httpStatus: 404, errorMessage: 'Expected HTTP 200, got 404', retryDelayMs: 0 });

        const worker = new QueueWorker({
            queueStore,
            onJobFailed: (summary, message) => failedNotifications.push({ summary, message }),
            getSameDomainDelayMs: () => 0,
            tickIntervalMs: 60000
        });

        await worker.start$();
        await worker.stop$();

        assert.equal(failedNotifications.length, 1);
        assert.equal(failedNotifications[0].summary.failedCount, 1);
        assert.match(failedNotifications[0].message, /Test "orphan-alert-job" failed/);
    });

    it('does not throw in stop$() if an in-flight tick rejects', async () => {
        const rejectingStore = {
            resetStaleInProgress$: async () => 0,
            completeOrphanedJobs$: async () => [],
            pruneCompletedJobs$: async () => 0,
            claimNextItem$: async () => {
                await new Promise(resolve => setTimeout(resolve, 20));
                throw new Error('simulated db error');
            }
        };

        const worker = new QueueWorker({
            queueStore: rejectingStore,
            getSameDomainDelayMs: () => 0
        });

        const tickPromise = worker.tick$().catch(() => false);
        await assert.doesNotReject(async () => {
            await worker.stop$();
        });
        await tickPromise;
    });
});
