import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasHeader from './HasHeader.js';

function makeReq(headers) {
    return {
        getResponseHeaders$: async () => headers
    };
}

describe('HasHeader', () => {
    it('checks presence case-insensitively and handles array headers', async () => {
        const validator = new HasHeader('X-Cache');
        validator.setRequest(makeReq({ 'x-cache': 'HIT' }));
        assert.equal(await validator.isValid$(), true);

        validator.setRequest(makeReq({}));
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /Missing HTTP header "X-Cache"/);

        const setCookie = new HasHeader('set-cookie', { includes: 'HttpOnly' });
        setCookie.setRequest(makeReq({ 'set-cookie': ['a=1; Path=/', 'b=2; HttpOnly'] }));
        assert.equal(await setCookie.isValid$(), true);
    });

    it('supports equals, includes, excludes, and matches (with stateful /g regex)', async () => {
        const eq = new HasHeader('x-env', { equals: 'production' });
        eq.setRequest(makeReq({ 'x-env': 'Production' }));
        assert.equal(await eq.isValid$(), true);

        const eqStrict = new HasHeader('x-env', { equals: 'production', caseSensitive: true });
        eqStrict.setRequest(makeReq({ 'x-env': 'Production' }));
        assert.equal(await eqStrict.isValid$(), false);

        const inc = new HasHeader('cache-control', { includes: ['public', 'max-age='] });
        inc.setRequest(makeReq({ 'cache-control': 'public, max-age=3600' }));
        assert.equal(await inc.isValid$(), true);

        const exc = new HasHeader('x-robots-tag', { excludes: 'noindex' });
        exc.setRequest(makeReq({})); // absent passes by default when only excludes is set
        assert.equal(await exc.isValid$(), true);

        exc.setRequest(makeReq({ 'x-robots-tag': 'noindex, nofollow' }));
        assert.equal(await exc.isValid$(), false);

        const excRequired = new HasHeader('x-robots-tag', { excludes: 'noindex', requirePresent: true });
        excRequired.setRequest(makeReq({}));
        assert.equal(await excRequired.isValid$(), false);

        const regex = new HasHeader('x-version', { matches: /^v\d+\.\d+$/g });
        regex.setRequest(makeReq({ 'x-version': 'v2.5' }));
        assert.equal(await regex.isValid$(), true);
        assert.equal(await regex.isValid$(), true);
    });

    it('supports absent mode', async () => {
        const validator = new HasHeader('X-Powered-By', { absent: true });
        validator.setRequest(makeReq({}));
        assert.equal(await validator.isValid$(), true);

        validator.setRequest(makeReq({ 'x-powered-by': 'PHP/8.3' }));
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /Forbidden HTTP header/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasHeader(''), /non-empty/);
        assert.throws(() => new HasHeader('x-a', { equals: 123 }), /equals/);
        assert.throws(() => new HasHeader('x-a', { includes: [] }), /empty array/);
        assert.throws(() => new HasHeader('x-a', { matches: 'abc' }), /RegExp/);
        assert.throws(() => new HasHeader('x-a', { absent: true, equals: 'x' }), /absent/);
        assert.throws(() => new HasHeader('x-a', { absent: true, requirePresent: true }), /absent/);
        assert.throws(() => new HasHeader('x-a', { requirePresent: 'yes' }), /boolean or null/);
    });
});
