import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import MatchesRegex from './MatchesRegex.js';

describe('MatchesRegex', () => {
    it('passes when body matches pattern(s) and fails when missing', async () => {
        const validator = new MatchesRegex([/version:\s+\d+\.\d+/i, /status:\s+ok/i]);
        validator.setRequest({ getResponseText$: async () => 'Version: 1.2\nStatus: ok' });
        assert.equal(await validator.isValid$(), true);

        validator.setRequest({ getResponseText$: async () => 'Version: 1.2\nStatus: degraded' });
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /did not match/);
    });

    it('supports negate mode for forbidden patterns', async () => {
        const validator = new MatchesRegex(/exception|traceback/i, { negate: true });
        validator.setRequest({ getResponseText$: async () => 'Healthy response' });
        assert.equal(await validator.isValid$(), true);

        validator.setRequest({ getResponseText$: async () => 'Unhandled Exception at line 12' });
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /matched forbidden pattern/);
    });

    it('resets stateful global regex lastIndex across repeated calls', async () => {
        const validator = new MatchesRegex(/ok/g);
        validator.setRequest({ getResponseText$: async () => 'ok' });
        assert.equal(await validator.isValid$(), true);
        assert.equal(await validator.isValid$(), true);
    });

    it('validates constructor arguments strictly', () => {
        assert.throws(() => new MatchesRegex('not-a-regex'), /RegExp/);
        assert.throws(() => new MatchesRegex([]), /non-empty/);
        assert.throws(() => new MatchesRegex([/ok/, 'bad']), /RegExp/);
    });
});
