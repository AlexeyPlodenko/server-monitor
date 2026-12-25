import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import IsValidAdsTxt from './IsValidAdsTxt.js';

const VALID_ADS_TXT = `# Authorized sellers
CONTACT=ads@example.com
OWNERDOMAIN=example.com
google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0
appnexus.com, 9876, reseller # trailing comment
`;

describe('IsValidAdsTxt', () => {
    it('passes for valid ads.txt with variables, comments, and records', async () => {
        const v = new IsValidAdsTxt({
            expectedEntries: [
                'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0',
                { domain: 'appnexus.com', publisherId: '9876', relationship: 'RESELLER' }
            ]
        }).setRequest({ getResponseText$: async () => VALID_ADS_TXT });
        assert.equal(await v.isValid$(), true);
    });

    it('supports allowEmpty and rejects empty content by default', async () => {
        const strict = new IsValidAdsTxt().setRequest({ getResponseText$: async () => '   ' });
        assert.equal(await strict.isValid$(), false);
        assert.match(await strict.errorMessage$(), /empty/);

        const lenient = new IsValidAdsTxt({ allowEmpty: true }).setRequest({ getResponseText$: async () => '' });
        assert.equal(await lenient.isValid$(), true);
    });

    it('rejects HTML error pages, malformed lines, bad relationships, unknown variables, and missing expected entries', async () => {
        const htmlV = new IsValidAdsTxt().setRequest({ getResponseText$: async () => '<!DOCTYPE html><html>404</html>' });
        assert.equal(await htmlV.isValid$(), false);
        assert.match(await htmlV.errorMessage$(), /HTML/);

        const badRel = new IsValidAdsTxt().setRequest({ getResponseText$: async () => 'google.com, pub-1, PARTNER' });
        assert.equal(await badRel.isValid$(), false);
        assert.match(await badRel.errorMessage$(), /DIRECT or RESELLER/);

        const badVar = new IsValidAdsTxt().setRequest({ getResponseText$: async () => 'FOOBAR=123' });
        assert.equal(await badVar.isValid$(), false);
        assert.match(await badVar.errorMessage$(), /unknown variable/);

        const badFields = new IsValidAdsTxt().setRequest({ getResponseText$: async () => 'google.com, pub-1' });
        assert.equal(await badFields.isValid$(), false);
        assert.match(await badFields.errorMessage$(), /3 or 4/);

        const missingExp = new IsValidAdsTxt({ expectedEntries: ['missing.com, 123, DIRECT'] }).setRequest({
            getResponseText$: async () => VALID_ADS_TXT
        });
        assert.equal(await missingExp.isValid$(), false);
        assert.match(await missingExp.errorMessage$(), /missing expected entry/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new IsValidAdsTxt({ expectedEntries: 'bad' }), /must be an array/);
        assert.throws(() => new IsValidAdsTxt({ expectedEntries: ['bad'] }), /expectedEntries/);
        assert.throws(() => new IsValidAdsTxt({ expectedEntries: [{ domain: '', publisherId: '1' }] }), /domain/);
        assert.throws(() => new IsValidAdsTxt({ expectedEntries: [{ domain: 'a.com', publisherId: '1', relationship: 'BAD' }] }), /relationship/);
        assert.throws(() => new IsValidAdsTxt({ expectedEntries: [', pub-1, DIRECT'] }), /non-empty/);
    });

    it('accepts punycode TLDs and matches certAuthorityId case-insensitively', async () => {
        const v = new IsValidAdsTxt({
            expectedEntries: ['example.xn--p1ai, pub-1, DIRECT, F08C47FEC0942FA0']
        }).setRequest({
            getResponseText$: async () => 'example.xn--p1ai, pub-1, DIRECT, f08c47fec0942fa0'
        });
        assert.equal(await v.isValid$(), true);
    });
});
