import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasRedirectChain from './HasRedirectChain.js';

function makeReq(chain, finalUrl) {
    return {
        getRedirectChain$: async () => chain,
        getFinalUrl$: async () => finalUrl
    };
}

describe('HasRedirectChain', () => {
    it('validates minHops, maxHops, expectedStatuses (exact & wildcards), expectedFinalOrigin, and expectedFinalUrl', async () => {
        const chain = [
            { url: 'http://example.com', statusCode: 301, location: 'https://example.com' },
            { url: 'https://example.com', statusCode: 302, location: 'https://www.example.com/' }
        ];
        const finalUrl = 'https://www.example.com/';

        const v = new HasRedirectChain({
            minHops: 1,
            maxHops: 3,
            expectedStatuses: [301, '30x'],
            expectedFinalOrigin: 'https://www.example.com',
            expectedFinalUrl: /^https:\/\/www\.example\.com\/$/g,
            forbidHttpDowngrade: true
        });
        v.setRequest(makeReq(chain, finalUrl));
        assert.equal(await v.isValid$(), true);
        assert.equal(await v.isValid$(), true);

        const wrongStatus = new HasRedirectChain({ expectedStatuses: [301, 307] });
        wrongStatus.setRequest(makeReq(chain, finalUrl));
        assert.equal(await wrongStatus.isValid$(), false);
        assert.match(await wrongStatus.errorMessage$(), /hop #2 status mismatch/);

        const wrongOrigin = new HasRedirectChain({ expectedFinalOrigin: 'https://other.example' });
        wrongOrigin.setRequest(makeReq(chain, finalUrl));
        assert.equal(await wrongOrigin.isValid$(), false);
        assert.match(await wrongOrigin.errorMessage$(), /origin mismatch/);

        const wrongHops = new HasRedirectChain({ maxHops: 1 });
        wrongHops.setRequest(makeReq(chain, finalUrl));
        assert.equal(await wrongHops.isValid$(), false);
        assert.match(await wrongHops.errorMessage$(), /at most 1 redirect hop/);
    });

    it('detects HTTPS-to-HTTP downgrades when forbidHttpDowngrade is true', async () => {
        const v = new HasRedirectChain({ forbidHttpDowngrade: true });
        v.setRequest(makeReq(
            [{ url: 'https://example.com', statusCode: 301, location: 'http://example.com/insecure' }],
            'http://example.com/insecure'
        ));
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /downgrade/);
    });

    it('fails cleanly when request driver lacks redirect tracking methods', async () => {
        const v = new HasRedirectChain({ maxHops: 2 });
        v.setRequest({});
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /getRedirectChain\$/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasRedirectChain({ minHops: -1 }), /minHops/);
        assert.throws(() => new HasRedirectChain({ maxHops: 1.5 }), /maxHops/);
        assert.throws(() => new HasRedirectChain({ minHops: 3, maxHops: 1 }), /cannot exceed/);
        assert.throws(() => new HasRedirectChain({ expectedFinalUrl: 123 }), /expectedFinalUrl/);
        assert.throws(() => new HasRedirectChain({ expectedFinalOrigin: 'not-a-url' }), /expectedFinalOrigin/);
        assert.throws(() => new HasRedirectChain({ expectedStatuses: 301 }), /must be an array/);
        assert.throws(() => new HasRedirectChain({ expectedStatuses: [null] }), /expectedStatuses\[0\]/);
    });
});
