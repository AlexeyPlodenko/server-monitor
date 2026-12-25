import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ValidationFailed from './ValidationFailed.js';

describe('ValidationFailed', () => {
    it('extends Error and preserves message and stack trace', () => {
        const err = new ValidationFailed('Check failed');
        assert.ok(err instanceof Error);
        assert.ok(err instanceof ValidationFailed);
        assert.equal(err.message, 'Check failed');
        assert.ok(typeof err.stack === 'string' && err.stack.length > 0);
    });
});
