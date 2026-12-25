import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import AbstractValidator from './AbstractValidator.js';

describe('AbstractValidator', () => {
    it('stores and returns request (chainable), testName, and testUrl', () => {
        const validator = new AbstractValidator();
        const mockRequest = { id: 'req' };

        assert.equal(validator.setRequest(mockRequest), validator);
        assert.equal(validator.getRequest(), mockRequest);

        validator.setTestName('homepage');
        assert.equal(validator.getTestName(), 'homepage');

        validator.setTestUrl('https://example.com');
        assert.equal(validator.getTestUrl(), 'https://example.com');
    });

    it('throws Not implemented for abstract async methods', async () => {
        const validator = new AbstractValidator();

        await assert.rejects(() => validator.getValue$(), /Not implemented!/);
        await assert.rejects(() => validator.isValid$(), /Not implemented!/);
        await assert.rejects(() => validator.errorMessage$(), /Not implemented!/);
    });
});
