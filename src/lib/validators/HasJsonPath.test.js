import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasJsonPath from './HasJsonPath.js';

const SAMPLE_BODY = JSON.stringify({
    status: 'ok',
    count: 0,
    healthy: true,
    maintenance: false,
    error: null,
    meta: { 'api-version': 'v2.1.0', region: 'eu-north-1' },
    items: [{ id: 1, name: 'alpha' }, { id: 2, name: 'beta' }],
    tags: ['web', 'api']
});

function makeReq(body = SAMPLE_BODY) {
    return { getResponseText$: async () => body };
}

describe('HasJsonPath', () => {
    it('resolves dot paths, $. prefix, bracket indices, quoted keys, and .length', async () => {
        assert.equal(await new HasJsonPath('status', { equals: 'ok' }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('$.meta["api-version"]', { matches: /^v2\./g }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath("meta['region']", { equals: 'eu-north-1' }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('items[1].name', { equals: 'beta' }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('items.length', { equals: 2 }).setRequest(makeReq()).isValid$(), true);
    });

    it('handles falsy equals values (0, false, null) and deep equality accurately', async () => {
        assert.equal(await new HasJsonPath('count', { equals: 0 }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('maintenance', { equals: false }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('error', { equals: null }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('items[0]', { equals: { id: 1, name: 'alpha' } }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('status', { notEquals: 'error' }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('status', { notEquals: 'ok' }).setRequest(makeReq()).isValid$(), false);
    });

    it('supports type, includes, matches (resetting /g), min/max, minLength/maxLength, and predicate', async () => {
        assert.equal(await new HasJsonPath('tags', { type: 'array', includes: ['web', 'api'], minLength: 2, maxLength: 5 }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('error', { type: 'null' }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('status', { includes: 'o' }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('items[0].id', { min: 1, max: 10 }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('items[0].id', { min: 5 }).setRequest(makeReq()).isValid$(), false);
        assert.equal(await new HasJsonPath('items', { predicate: (arr) => arr.some((i) => i.id === 2) }).setRequest(makeReq()).isValid$(), true);
        assert.equal(await new HasJsonPath('items', { predicate: (arr) => arr.length > 5 }).setRequest(makeReq()).isValid$(), false);

        const gRegex = new HasJsonPath('$.meta["api-version"]', { matches: /^v\d+\.\d+\.\d+$/g }).setRequest(makeReq());
        assert.equal(await gRegex.isValid$(), true);
        assert.equal(await gRegex.isValid$(), true);
    });

    it('fails cleanly on missing paths, invalid JSON, and prototype-polluting keys', async () => {
        const missing = new HasJsonPath('does.not.exist').setRequest(makeReq());
        assert.equal(await missing.isValid$(), false);
        assert.match(await missing.errorMessage$(), /was not found/);

        const invalidJson = new HasJsonPath('status').setRequest(makeReq('<html>bad</html>'));
        assert.equal(await invalidJson.isValid$(), false);
        assert.match(await invalidJson.errorMessage$(), /Invalid JSON response/);

        assert.throws(() => new HasJsonPath('__proto__.polluted'), /Forbidden key/);
        assert.throws(() => new HasJsonPath('a["constructor"]'), /Forbidden key/);
        assert.throws(() => new HasJsonPath('a.prototype'), /Forbidden key/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasJsonPath(''), /non-empty/);
        assert.throws(() => new HasJsonPath('$.'), /Invalid JSON path/);
        assert.throws(() => new HasJsonPath('a["]'), /unclosed quoted key/);
        assert.throws(() => new HasJsonPath('a["x"y]'), /expected "\]"/);
        assert.throws(() => new HasJsonPath('a..b'), /Invalid JSON path/);
        assert.throws(() => new HasJsonPath('a[0'), /unclosed bracket/);
        assert.throws(() => new HasJsonPath('a', { type: 'float' }), /type/);
        assert.throws(() => new HasJsonPath('a', { matches: 'x' }), /RegExp/);
        assert.throws(() => new HasJsonPath('a', { min: 10, max: 5 }), /cannot exceed/);
        assert.throws(() => new HasJsonPath('a', { minLength: 5, maxLength: 2 }), /cannot exceed/);
        assert.throws(() => new HasJsonPath('a', { predicate: 'fn' }), /function/);
    });

    it('supports escaped quotes and closing brackets inside quoted bracket keys', () => {
        assert.deepEqual(HasJsonPath.parsePath('a["foo]bar"]["x\\"y"]'), ['a', 'foo]bar', 'x"y']);
    });
});
