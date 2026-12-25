import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatQueueStatus, parseQueueStatusArgs } from './queueStatus.js';

describe('queueStatus', () => {
    it('returns friendly message when no jobs exist', () => {
        assert.equal(formatQueueStatus([]), 'No queued jobs found.');
    });

    it('formats active job with progress percentage and ETA', () => {
        const output = formatQueueStatus([
            {
                id: 1,
                testName: 'example.com/sitemap.xml links',
                status: 'running',
                totalCount: 100,
                passedCount: 24,
                failedCount: 1,
                inProgressCount: 1,
                pendingCount: 74,
                skippedCount: 0,
                delayBetweenRequestsMs: 3000,
                failedItems: [
                    { url: 'https://example.com/broken', errorMessage: 'Expected HTTP 200, got 404' }
                ]
            }
        ]);

        assert.match(output, /Job #1 \[running\] "example\.com\/sitemap\.xml links" \(25\/100 \| 25%\)/);
        assert.match(output, /passed: 24 \| failed: 1 \| in_progress: 1 \| pending: 74 \| skipped: 0/);
        assert.match(output, /eta: ~3m 45s \(delay: 3000ms\)/);
        assert.match(output, /https:\/\/example\.com\/broken \(Expected HTTP 200, got 404\)/);
    });

    it('omits ETA for completed jobs', () => {
        const output = formatQueueStatus([
            {
                id: 2,
                testName: 'done-job',
                status: 'done',
                totalCount: 2,
                passedCount: 2,
                failedCount: 0,
                inProgressCount: 0,
                pendingCount: 0,
                skippedCount: 0,
                delayBetweenRequestsMs: 3000,
                failedItems: []
            }
        ]);

        assert.match(output, /Job #2 \[done\] "done-job" \(2\/2 \| 100%\)/);
        assert.doesNotMatch(output, /eta:/);
        assert.doesNotMatch(output, /failures:/);
    });

    it('appends truncation notice when failedCount exceeds failedItems length', () => {
        const output = formatQueueStatus([
            {
                id: 3,
                testName: 'many-failures',
                status: 'done',
                totalCount: 20,
                passedCount: 8,
                failedCount: 12,
                inProgressCount: 0,
                pendingCount: 0,
                skippedCount: 0,
                delayBetweenRequestsMs: 3000,
                failedItems: [
                    { url: 'https://example.com/1', errorMessage: 'Expected HTTP 200, got 404' }
                ]
            }
        ]);

        assert.match(output, /\.\.\.and 11 more failing URLs\./);
    });

    it('parses watch and interval CLI flags and rejects invalid intervals', () => {
        assert.deepEqual(parseQueueStatusArgs([]), { watch: false, intervalMs: 3000 });
        assert.deepEqual(parseQueueStatusArgs(['--watch']), { watch: true, intervalMs: 3000 });
        assert.deepEqual(parseQueueStatusArgs(['-w', '--interval=5000']), { watch: true, intervalMs: 5000 });

        for (const bad of ['--interval=0', '--interval=100', '--interval=abc', '--interval=1500.5', '--interval=1e3', '--interval=9999999999']) {
            assert.throws(() => parseQueueStatusArgs([bad]), /Invalid --interval value/);
        }
    });
});
