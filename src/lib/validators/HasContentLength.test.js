import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasContentLength from './HasContentLength.js';

describe('HasContentLength', () => {
    it('validates minBytes and maxBytes using getResponseByteLength$ when available', async () => {
        const validator = new HasContentLength({ minBytes: 5, maxBytes: 10 });
        validator.setRequest({ getResponseByteLength$: async () => 8 });
        assert.equal(await validator.isValid$(), true);

        validator.setRequest({ getResponseByteLength$: async () => 4 });
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /4 byte\(s\) is below minimum 5 byte\(s\)/);

        validator.setRequest({ getResponseByteLength$: async () => 12 });
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /12 byte\(s\) exceeds maximum 10 byte\(s\)/);
    });

    it('falls back to UTF-8 byte length of response text (not character length)', async () => {
        const text = '\u20AC\u20AC'; // 2 chars, 6 UTF-8 bytes
        const validator = new HasContentLength({ minBytes: 6, maxBytes: 6 });
        validator.setRequest({ getResponseText$: async () => text });
        assert.equal(await validator.isValid$(), true);
    });

    it('supports useHeaderOnly mode and rejects missing/malformed Content-Length headers', async () => {
        const validator = new HasContentLength({ minBytes: 100, useHeaderOnly: true });
        validator.setRequest({ getResponseHeaders$: async () => ({ 'content-length': '250' }) });
        assert.equal(await validator.isValid$(), true);

        validator.setRequest({ getResponseHeaders$: async () => ({}) });
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /Missing Content-Length/);

        validator.setRequest({ getResponseHeaders$: async () => ({ 'content-length': 'chunked' }) });
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /Invalid Content-Length/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasContentLength({}), /at least one/);
        assert.throws(() => new HasContentLength({ minBytes: -1 }), /minBytes/);
        assert.throws(() => new HasContentLength({ maxBytes: 1.5 }), /maxBytes/);
        assert.throws(() => new HasContentLength({ minBytes: 10, maxBytes: 5 }), /cannot exceed/);
    });
});
