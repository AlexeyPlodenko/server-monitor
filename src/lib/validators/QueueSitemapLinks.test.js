import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Storage from '../Storage.js';
import SqliteQueueStore from '../queue/SqliteQueueStore.js';
import QueueSitemapLinks from './QueueSitemapLinks.js';

describe('QueueSitemapLinks', () => {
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

    it('enqueues unique <url><loc> URLs and ignores <image:loc>', async () => {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
    <url>
        <loc>https://example.com/a?foo=1&amp;bar=2</loc>
        <image:image>
            <image:loc>https://example.com/img.jpg</image:loc>
        </image:image>
    </url>
    <url>
        <loc>https://example.com/a?foo=1&amp;bar=2</loc>
    </url>
    <url>
        <loc>https://example.com/b</loc>
    </url>
</urlset>`;

        const validator = new QueueSitemapLinks();
        validator.setRequest({
            getUrl: () => 'https://example.com/sitemap.xml',
            getResponseText$: async () => xml
        });
        validator.setTestName('example.com sitemap links');
        validator.setTestUrl('https://example.com/sitemap.xml');
        validator.setQueueStore(queueStore);

        assert.equal(validator.isDeferred(), false);
        assert.equal(await validator.isValid$(), true);
        assert.equal(validator.isDeferred(), true);

        const first = await queueStore.claimNextItem$();

        assert.equal(first.url, 'https://example.com/a?foo=1&bar=2');
        assert.equal(first.domain, 'example.com');
        assert.deepEqual(first.validStatusCodes, [200]);
        assert.equal(first.delayBetweenRequestsMs, 3000);
        assert.equal(first.method, 'GET');
        await queueStore.completeItem$(first.id, { httpStatus: 200 });
        assert.equal(await queueStore.claimNextItem$(), null);
        // Reset next_run_at directly to verify second item was also enqueued
        storage.getDb().prepare(`UPDATE queue_jobs SET next_run_at = 0`).run();
        const secondAfterDelay = await queueStore.claimNextItem$();
        assert.equal(secondAfterDelay.url, 'https://example.com/b');
        assert.equal(await queueStore.claimNextItem$(), null);
    });

    it('supports custom validStatusCodes array, single code, and delayBetweenRequestsMs', async () => {
        const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url></urlset>`;

        const arrayValidator = new QueueSitemapLinks({
            validStatusCodes: [200, 301, 200],
            delayBetweenRequestsMs: 1500
        });
        arrayValidator.setRequest({
            getUrl: () => 'https://example.com/sitemap.xml',
            getResponseText$: async () => xml
        });
        arrayValidator.setTestName('custom-array');
        arrayValidator.setQueueStore(queueStore);

        assert.equal(await arrayValidator.isValid$(), true);
        const item1 = await queueStore.claimNextItem$();
        assert.deepEqual(item1.validStatusCodes, [200, 301]);
        assert.equal(item1.delayBetweenRequestsMs, 1500);

        const singleValidator = new QueueSitemapLinks({
            validStatusCodes: 204,
            delayBetweenRequestsMs: 0
        });
        singleValidator.setRequest({
            getUrl: () => 'https://example.com/sitemap2.xml',
            getResponseText$: async () => xml
        });
        singleValidator.setTestName('custom-single');
        singleValidator.setQueueStore(queueStore);

        assert.equal(await singleValidator.isValid$(), true);
        const item2 = await queueStore.claimNextItem$();
        assert.deepEqual(item2.validStatusCodes, [204]);
        assert.equal(item2.delayBetweenRequestsMs, 0);
    });

    it('supports default, custom, and disabled maxFailures options', async () => {
        const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url></urlset>`;

        const cases = [
            { name: 'mf-default', options: {}, expected: 5 },
            { name: 'mf-custom', options: { maxFailures: 10 }, expected: 10 },
            { name: 'mf-zero', options: { maxFailures: 0 }, expected: null },
            { name: 'mf-null', options: { maxFailures: null }, expected: null }
        ];

        for (const tc of cases) {
            const validator = new QueueSitemapLinks(tc.options);
            validator.setRequest({
                getUrl: () => `https://example.com/${tc.name}.xml`,
                getResponseText$: async () => xml
            });
            validator.setTestName(tc.name);
            validator.setQueueStore(queueStore);
            assert.equal(await validator.isValid$(), true);

            const row = storage.getDb().prepare('SELECT max_failures FROM queue_jobs WHERE test_name = ?').get(tc.name);
            assert.equal(row.max_failures, tc.expected);
        }
    });

    it('supports maxFailureStatusCodes and wildcard validStatusCodes options', async () => {
        const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url></urlset>`;

        const cases = [
            { name: 'mfsc-default', options: {}, expected: null, expectedValid: [200] },
            { name: 'mfsc-5xx', options: { maxFailureStatusCodes: '5XX', validStatusCodes: ['2xx'] }, expected: ['5xx'], expectedValid: ['2xx'] },
            { name: 'mfsc-mixed', options: { maxFailureStatusCodes: ['50X', 429] }, expected: ['50x', 429], expectedValid: [200] }
        ];

        for (const tc of cases) {
            const validator = new QueueSitemapLinks(tc.options);
            validator.setRequest({
                getUrl: () => `https://example.com/${tc.name}.xml`,
                getResponseText$: async () => xml
            });
            validator.setTestName(tc.name);
            validator.setQueueStore(queueStore);
            assert.equal(await validator.isValid$(), true);

            const jobRow = storage.getDb().prepare('SELECT id, max_failure_status_codes FROM queue_jobs WHERE test_name = ?').get(tc.name);
            assert.deepEqual(
                jobRow.max_failure_status_codes ? JSON.parse(jobRow.max_failure_status_codes) : null,
                tc.expected
            );

            const itemRow = storage.getDb().prepare('SELECT valid_status_codes FROM queue_items WHERE job_id = ?').get(jobRow.id);
            assert.deepEqual(JSON.parse(itemRow.valid_status_codes), tc.expectedValid);
        }
    });

    it('rejects invalid constructor options', () => {
        assert.throws(() => new QueueSitemapLinks({ validStatusCodes: [] }), /validStatusCodes/);
        assert.throws(() => new QueueSitemapLinks({ validStatusCodes: [99] }), /validStatusCodes/);
        assert.throws(() => new QueueSitemapLinks({ validStatusCodes: ['6xx'] }), /validStatusCodes/);
        assert.throws(() => new QueueSitemapLinks({ delayBetweenRequestsMs: -1 }), /delayBetweenRequestsMs/);
        assert.throws(() => new QueueSitemapLinks({ maxAttempts: 0 }), /maxAttempts/);
        assert.throws(() => new QueueSitemapLinks({ maxFailures: -1 }), /maxFailures/);
        assert.throws(() => new QueueSitemapLinks({ maxFailures: 1.5 }), /maxFailures/);
        assert.throws(() => new QueueSitemapLinks({ maxFailures: '5' }), /maxFailures/);
        assert.throws(() => new QueueSitemapLinks({ maxFailureStatusCodes: [] }), /maxFailureStatusCodes/);
        assert.throws(() => new QueueSitemapLinks({ maxFailureStatusCodes: ['6xx'] }), /maxFailureStatusCodes/);
        assert.throws(() => new QueueSitemapLinks({ maxFailureStatusCodes: ['5x0'] }), /maxFailureStatusCodes/);
    });

    it('returns false when sitemap XML is invalid', async () => {
        const validator = new QueueSitemapLinks();
        validator.setRequest({
            getResponseText$: async () => '<urlset></urlset>'
        });
        validator.setQueueStore(queueStore);

        assert.equal(await validator.isValid$(), false);
        assert.equal(await validator.errorMessage$(), 'Invalid sitemap XML: <urlset> must contain at least one <url> element.');
    });

    it('returns false for <sitemapindex> documents', async () => {
        const xml = `<?xml version="1.0"?><sitemapindex><sitemap><loc>https://example.com/s1.xml</loc></sitemap></sitemapindex>`;
        const validator = new QueueSitemapLinks();
        validator.setRequest({
            getResponseText$: async () => xml
        });
        validator.setQueueStore(queueStore);

        assert.equal(await validator.isValid$(), false);
        assert.equal(await validator.errorMessage$(), 'QueueSitemapLinks currently supports <urlset> sitemaps only.');
    });

    it('returns false when queue store is not configured', async () => {
        const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url></urlset>`;
        const validator = new QueueSitemapLinks();
        validator.setRequest({
            getResponseText$: async () => xml
        });

        assert.equal(await validator.isValid$(), false);
        assert.equal(validator.isDeferred(), false);
        assert.equal(await validator.errorMessage$(), 'Queue store is not configured for QueueSitemapLinks.');
    });

    it('marks deferred true even when skipped due to an active job', async () => {
        const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url></urlset>`;
        const validator = new QueueSitemapLinks();
        validator.setRequest({
            getUrl: () => 'https://example.com/sitemap.xml',
            getResponseText$: async () => xml
        });
        validator.setTestName('dup-deferred');
        validator.setQueueStore(queueStore);

        assert.equal(await validator.isValid$(), true);
        assert.equal(validator.isDeferred(), true);

        // Second run while job is still active skips enqueueing and stays deferred
        assert.equal(await validator.isValid$(), true);
        assert.equal(validator.isDeferred(), true);
    });

    it('follows nested <sitemapindex> when followSitemapIndex is true, deduplicates URLs, and enforces limits', async () => {
        const indexXml = `<?xml version="1.0"?>
<sitemapindex>
    <sitemap><loc>https://example.com/sub-a.xml</loc></sitemap>
    <sitemap><loc>https://example.com/sub-b.xml</loc></sitemap>
</sitemapindex>`;
        const subAXml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/p1</loc></url><url><loc>https://example.com/p2</loc></url></urlset>`;
        const subBXml = `<?xml version="1.0"?>
<sitemapindex>
    <sitemap><loc>https://example.com/sub-c.xml</loc></sitemap>
    <sitemap><loc>https://example.com/sitemap.xml</loc></sitemap>
</sitemapindex>`;
        const subCXml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/p2</loc></url><url><loc>https://example.com/p3</loc></url></urlset>`;

        const map = new Map([
            ['https://example.com/sub-a.xml', subAXml],
            ['https://example.com/sub-b.xml', subBXml],
            ['https://example.com/sub-c.xml', subCXml]
        ]);

        const validator = new QueueSitemapLinks({
            followSitemapIndex: true,
            maxDepth: 2,
            maxSubSitemaps: 10,
            maxUrls: 2,
            fetchSitemap$: async (url) => {
                if (!map.has(url)) throw new Error('404');
                return map.get(url);
            }
        });
        validator.setRequest({
            getUrl: () => 'https://example.com/sitemap.xml',
            getResponseText$: async () => indexXml
        });
        validator.setTestName('nested-index');
        validator.setTestUrl('https://example.com/sitemap.xml');
        validator.setQueueStore(queueStore);

        assert.equal(await validator.isValid$(), true);
        assert.equal(validator.isDeferred(), true);

        const job = storage.getDb().prepare('SELECT total_count FROM queue_jobs WHERE test_name = ?').get('nested-index');
        assert.equal(job.total_count, 2); // capped at maxUrls = 2

        // Exceeding maxDepth
        const shallow = new QueueSitemapLinks({
            followSitemapIndex: true,
            maxDepth: 1,
            fetchSitemap$: async (url) => map.get(url)
        });
        shallow.setRequest({ getUrl: () => 'https://example.com/sitemap.xml', getResponseText$: async () => indexXml });
        shallow.setQueueStore(queueStore);
        assert.equal(await shallow.isValid$(), false);
        assert.match(await shallow.errorMessage$(), /maxDepth/);

        // Exceeding maxSubSitemaps
        const smallSub = new QueueSitemapLinks({
            followSitemapIndex: true,
            maxSubSitemaps: 1,
            fetchSitemap$: async (url) => map.get(url)
        });
        smallSub.setRequest({ getUrl: () => 'https://example.com/sitemap.xml', getResponseText$: async () => indexXml });
        smallSub.setQueueStore(queueStore);
        assert.equal(await smallSub.isValid$(), false);
        assert.match(await smallSub.errorMessage$(), /maxSubSitemaps/);

        // Child fetch error propagation
        const failing = new QueueSitemapLinks({
            followSitemapIndex: true,
            fetchSitemap$: async () => { throw new Error('HTTP 500'); }
        });
        failing.setRequest({ getUrl: () => 'https://example.com/sitemap.xml', getResponseText$: async () => indexXml });
        failing.setQueueStore(queueStore);
        assert.equal(await failing.isValid$(), false);
        assert.match(await failing.errorMessage$(), /Failed to fetch child sitemap/);

        // Constructor validation
        assert.throws(() => new QueueSitemapLinks({ maxDepth: 0 }), /maxDepth/);
        assert.throws(() => new QueueSitemapLinks({ maxSubSitemaps: 0 }), /maxSubSitemaps/);
        assert.throws(() => new QueueSitemapLinks({ maxUrls: 0 }), /maxUrls/);
        assert.throws(() => new QueueSitemapLinks({ fetchSitemap$: 'nope' }), /function/);
    });
});
