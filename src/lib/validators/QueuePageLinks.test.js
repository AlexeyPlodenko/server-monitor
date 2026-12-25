import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Storage from '../Storage.js';
import SqliteQueueStore from '../queue/SqliteQueueStore.js';
import QueuePageLinks from './QueuePageLinks.js';

describe('QueuePageLinks', () => {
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

    it('extracts links and assets respecting <base href>, stripping #hash, and filtering schemes/external hosts', () => {
        const html = `
            <base href="https://example.com/app/">
            <a href="about#team">About</a>
            <a href="https://example.com/app/about#other">Dup</a>
            <a href="https://external.example/page">External</a>
            <a href="mailto:hi@example.com">Mail</a>
            <a href="tel:+123456789">Phone</a>
            <a href="javascript:void(0)">JS</a>
            <a href="#section">Anchor</a>
            <img src="logo.png" srcset="logo-2x.png 2x">
            <script src="/bundle.js"></script>
            <link rel="stylesheet" href="/app.css">
            <link rel="canonical" href="https://example.com/canonical-ignored">
            <img src="data:image/png;base64,abc">
        `;

        assert.deepEqual(QueuePageLinks.extractPageUrls(html, 'https://example.com/start'), [
            'https://example.com/app/about',
            'https://example.com/app/logo.png',
            'https://example.com/app/logo-2x.png',
            'https://example.com/bundle.js',
            'https://example.com/app.css'
        ]);

        const withExternal = QueuePageLinks.extractPageUrls(html, 'https://example.com/start', {
            includeExternal: true,
            includeAssets: false
        });
        assert.deepEqual(withExternal, [
            'https://example.com/app/about',
            'https://external.example/page'
        ]);

        const assetsOnly = QueuePageLinks.extractPageUrls(html, 'https://example.com/start', {
            includeLinks: false,
            ignorePatterns: [/\.css$/g],
            maxUrls: 2
        });
        assert.deepEqual(assetsOnly, [
            'https://example.com/app/logo.png',
            'https://example.com/app/logo-2x.png'
        ]);
    });

    it('enqueues extracted URLs into SQLite queue and marks validator deferred', async () => {
        const html = '<a href="/a">A</a><img src="/img.png">';
        const v = new QueuePageLinks({ validStatusCodes: ['2xx'], delayBetweenRequestsMs: 500 });
        v.setRequest({
            getUrl: () => 'https://example.com/',
            getResponseText$: async () => html
        });
        v.setTestName('homepage-crawl');
        v.setTestUrl('https://example.com/');
        v.setQueueStore(queueStore);

        assert.equal(v.isDeferred(), false);
        assert.equal(await v.isValid$(), true);
        assert.equal(v.isDeferred(), true);

        const first = await queueStore.claimNextItem$();
        assert.equal(first.url, 'https://example.com/a');
        assert.deepEqual(first.validStatusCodes, ['2xx']);
        assert.equal(first.delayBetweenRequestsMs, 500);
    });

    it('fails without queueStore or when empty (unless allowEmpty is true)', async () => {
        const noStore = new QueuePageLinks().setRequest({
            getUrl: () => 'https://example.com/',
            getResponseText$: async () => '<a href="/a">A</a>'
        });
        assert.equal(await noStore.isValid$(), false);
        assert.match(await noStore.errorMessage$(), /Queue store/);

        const emptyFail = new QueuePageLinks();
        emptyFail.setQueueStore(queueStore);
        emptyFail.setRequest({ getUrl: () => 'https://example.com/', getResponseText$: async () => '<p>No links</p>' });
        assert.equal(await emptyFail.isValid$(), false);
        assert.match(await emptyFail.errorMessage$(), /No checkable links/);

        const emptyOk = new QueuePageLinks({ allowEmpty: true });
        emptyOk.setQueueStore(queueStore);
        emptyOk.setRequest({ getUrl: () => 'https://example.com/', getResponseText$: async () => '<p>No links</p>' });
        assert.equal(await emptyOk.isValid$(), true);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new QueuePageLinks({ includeLinks: false, includeAssets: false }), /at least one/);
        assert.throws(() => new QueuePageLinks({ ignorePatterns: 'bad' }), /array of RegExp/);
        assert.throws(() => new QueuePageLinks({ ignorePatterns: ['bad'] }), /RegExp/);
        assert.throws(() => new QueuePageLinks({ maxUrls: 0 }), /positive integer/);
    });
});
