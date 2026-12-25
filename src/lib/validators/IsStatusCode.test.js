import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import IsStatusCode from './IsStatusCode.js';

describe('IsStatusCode', () => {
    it('returns true when status code matches a single expected code', async () => {
        const validator = new IsStatusCode(200);
        validator.setRequest({
            getResponseStatusCode$: async () => 200
        });

        assert.equal(await validator.isValid$(), true);
    });

    it('returns true when status code matches one of multiple expected codes', async () => {
        const validator = new IsStatusCode([200, 301, 302]);
        validator.setRequest({
            getResponseStatusCode$: async () => 301
        });

        assert.equal(await validator.isValid$(), true);
    });

    it('returns false and formatted error message when status code does not match', async () => {
        const validator = new IsStatusCode([200, 301]);
        validator.setRequest({
            getResponseStatusCode$: async () => 404
        });

        assert.equal(await validator.isValid$(), false);
        const errorMsg = await validator.errorMessage$();
        assert.equal(errorMsg, 'Invalid HTTP response status code. Expected: 200, 301. Got: 404.');
    });

    it('supports wildcard status code patterns and numeric strings', async () => {
        const twoXx = new IsStatusCode('2xx');
        twoXx.setRequest({ getResponseStatusCode$: async () => 204 });
        assert.equal(await twoXx.isValid$(), true);

        twoXx.setRequest({ getResponseStatusCode$: async () => 301 });
        assert.equal(await twoXx.isValid$(), false);

        const mixed = new IsStatusCode(['20x', 301, '404']);
        mixed.setRequest({ getResponseStatusCode$: async () => 201 });
        assert.equal(await mixed.isValid$(), true);

        mixed.setRequest({ getResponseStatusCode$: async () => 404 });
        assert.equal(await mixed.isValid$(), true);

        mixed.setRequest({ getResponseStatusCode$: async () => 500 });
        assert.equal(await mixed.isValid$(), false);
    });

    it('rejects invalid status code patterns', () => {
        assert.throws(() => new IsStatusCode([]), /expectedStatusCode/);
        assert.throws(() => new IsStatusCode(999), /expectedStatusCode/);
        assert.throws(() => new IsStatusCode('6xx'), /expectedStatusCode/);
    });
});
