import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Storage from '../Storage.js';
import HasUnchangedContent from './HasUnchangedContent.js';

describe('HasUnchangedContent', () => {
    let storage;

    beforeEach(async () => {
        storage = new Storage(':memory:');
        await storage.init$();
    });

    afterEach(async () => {
        await storage.close$();
    });

    it('records baseline in SQLite Storage on first run, passes when unchanged, and fails on change', async () => {
        const v = new HasUnchangedContent({ stateKey: 'home_hash' });
        v.setStorage(storage);

        v.setRequest({ getResponseText$: async () => '<h1>Hello</h1>' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => '<h1>Hello</h1>' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => '<h1>Defaced!</h1>' });
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /Content changed/);

        // updateBaselineOnChange defaults to false, so baseline remains original
        v.setRequest({ getResponseText$: async () => '<h1>Hello</h1>' });
        assert.equal(await v.isValid$(), true);
    });

    it('updates stored baseline when updateBaselineOnChange is true', async () => {
        const v = new HasUnchangedContent({ stateKey: 'rolling_hash', updateBaselineOnChange: true });
        v.setStorage(storage);

        v.setRequest({ getResponseText$: async () => 'v1' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => 'v2' });
        assert.equal(await v.isValid$(), false);

        v.setRequest({ getResponseText$: async () => 'v2' });
        assert.equal(await v.isValid$(), true);
    });

    it('supports expectedHash direct mode without storage', async () => {
        const hash = HasUnchangedContent.computeHash('hello world');
        const v = new HasUnchangedContent({ expectedHash: hash.toUpperCase() });
        v.setRequest({ getResponseText$: async () => 'hello world' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => 'tampered' });
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /Content hash mismatch/);
    });

    it('normalizes comments, scripts, whitespace, and non-global ignorePatterns across all matches', async () => {
        const v = new HasUnchangedContent({
            stripComments: true,
            stripScripts: true,
            collapseWhitespace: true,
            ignorePatterns: [/ts=\d+/]
        });

        v.setRequest({ getResponseText$: async () => '<!-- a --><div>  ok ts=111 ts=222  </div><script>x=1</script>' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => '<!-- b --><div> ok ts=999 ts=888 </div><script>y=2</script>' });
        assert.equal(await v.isValid$(), true);
    });

    it('supports extractPattern and fails if pattern does not match', async () => {
        const v = new HasUnchangedContent({ extractPattern: /<main>([\s\S]*?)<\/main>/i });
        v.setRequest({ getResponseText$: async () => '<header>A</header><main>Stable</main>' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => '<header>B</header><main>Stable</main>' });
        assert.equal(await v.isValid$(), true);

        v.setRequest({ getResponseText$: async () => '<div>No main tag</div>' });
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /extraction pattern/);

        // Also works when extractPattern has the global /g flag
        const globalExtract = new HasUnchangedContent({ extractPattern: /<main>([\s\S]*?)<\/main>/ig });
        globalExtract.setRequest({ getResponseText$: async () => '<header>A</header><main>Stable</main>' });
        assert.equal(await globalExtract.isValid$(), true);
        globalExtract.setRequest({ getResponseText$: async () => '<header>B</header><main>Changed</main>' });
        assert.equal(await globalExtract.isValid$(), false);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasUnchangedContent({ expectedHash: 'not-a-sha256' }), /64-character/);
        assert.throws(() => new HasUnchangedContent({ stateKey: '   ' }), /non-empty/);
        assert.throws(() => new HasUnchangedContent({ ignorePatterns: 'x' }), /array of RegExp/);
        assert.throws(() => new HasUnchangedContent({ ignorePatterns: ['x'] }), /RegExp/);
        assert.throws(() => new HasUnchangedContent({ extractPattern: 'x' }), /RegExp/);
        assert.throws(() => new HasUnchangedContent({ store: {} }), /getAppState\$/);
    });
});
