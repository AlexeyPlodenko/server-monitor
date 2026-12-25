import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import DoesNotHaveText from './DoesNotHaveText.js';

describe('DoesNotHaveText', () => {
    it('passes when forbidden text is absent', async () => {
        const validator = new DoesNotHaveText('Fatal error');
        validator.setRequest({ getResponseText$: async () => '<html><body>All good</body></html>' });
        assert.equal(await validator.isValid$(), true);
    });

    it('fails and lists matched forbidden strings', async () => {
        const validator = new DoesNotHaveText(['Fatal error', 'Maintenance']);
        validator.setRequest({ getResponseText$: async () => 'Fatal error: DB down during Maintenance' });
        assert.equal(await validator.isValid$(), false);
        const msg = await validator.errorMessage$();
        assert.match(msg, /"Fatal error"/);
        assert.match(msg, /"Maintenance"/);
    });

    it('respects caseSensitive option (default true)', async () => {
        const sensitive = new DoesNotHaveText('fatal error');
        sensitive.setRequest({ getResponseText$: async () => 'Fatal Error' });
        assert.equal(await sensitive.isValid$(), true);

        const insensitive = new DoesNotHaveText('fatal error', { caseSensitive: false });
        insensitive.setRequest({ getResponseText$: async () => 'Fatal Error' });
        assert.equal(await insensitive.isValid$(), false);
    });

    it('validates constructor arguments strictly', () => {
        assert.throws(() => new DoesNotHaveText(''), /non-empty/);
        assert.throws(() => new DoesNotHaveText([]), /non-empty/);
        assert.throws(() => new DoesNotHaveText(['ok', '']), /non-empty/);
        assert.throws(() => new DoesNotHaveText(123), /non-empty/);
    });
});
