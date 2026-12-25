import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasValidDomain from './HasValidDomain.js';

const NOW_MS = Date.parse('2026-06-01T00:00:00.000Z');

function makeMockRdapRequest(info) {
    return {
        getDomainInfo$: async () => info
    };
}

describe('HasValidDomain', () => {
    it('passes for a valid domain with sufficient days remaining', async () => {
        const v = new HasValidDomain({ minDaysRemaining: 30, now: NOW_MS });
        v.setRequest(makeMockRdapRequest({
            domain: 'example.com',
            source: 'rdap',
            expirationDate: '2026-09-01T00:00:00.000Z',
            statuses: ['client transfer prohibited'],
            nameservers: ['ns1.example.com', 'ns2.example.com']
        }));

        assert.equal(await v.isValid$(), true);
    });

    it('fails when domain is expiring soon or already expired', async () => {
        const soon = new HasValidDomain({ minDaysRemaining: 30, now: NOW_MS });
        soon.setRequest(makeMockRdapRequest({
            domain: 'example.com',
            source: 'rdap',
            expirationDate: '2026-06-15T00:00:00.000Z', // 14 days left
            statuses: ['active']
        }));
        assert.equal(await soon.isValid$(), false);
        assert.match(await soon.errorMessage$(), /expires in 14\.0 day\(s\)/);

        const expired = new HasValidDomain({ minDaysRemaining: 30, now: NOW_MS });
        expired.setRequest(makeMockRdapRequest({
            domain: 'example.com',
            source: 'rdap',
            expirationDate: '2026-05-25T00:00:00.000Z', // 7 days ago
            statuses: ['active']
        }));
        assert.equal(await expired.isValid$(), false);
        assert.match(await expired.errorMessage$(), /expired 7\.0 day\(s\) ago/);
    });

    it('handles missing expirationDate (e.g. .lv WHOIS) according to requireExpirationDate', async () => {
        const lvInfo = {
            domain: 'example.lv',
            source: 'whois',
            expirationDate: null,
            statuses: ['active'],
            nameservers: ['ns1.example.lv']
        };

        const strict = new HasValidDomain({ now: NOW_MS });
        strict.setRequest(makeMockRdapRequest(lvInfo));
        assert.equal(await strict.isValid$(), false);
        assert.match(await strict.errorMessage$(), /requireExpirationDate: false/);

        const relaxed = new HasValidDomain({ requireExpirationDate: false, now: NOW_MS });
        relaxed.setRequest(makeMockRdapRequest(lvInfo));
        assert.equal(await relaxed.isValid$(), true);
    });

    it('normalizes camelCase/hyphenated/spaced statuses for forbidden and allowed checks', async () => {
        const holdInfo = {
            domain: 'example.com',
            source: 'rdap',
            expirationDate: '2027-01-01T00:00:00.000Z',
            statuses: ['clientHold']
        };

        const defaultCheck = new HasValidDomain({ now: NOW_MS }).setRequest(makeMockRdapRequest(holdInfo));
        assert.equal(await defaultCheck.isValid$(), false);
        assert.match(await defaultCheck.errorMessage$(), /forbidden status: client hold/);

        const disabledForbidden = new HasValidDomain({ forbiddenStatuses: [], now: NOW_MS }).setRequest(makeMockRdapRequest(holdInfo));
        assert.equal(await disabledForbidden.isValid$(), true);

        const allowed = new HasValidDomain({ allowedStatuses: ['clientTransferProhibited'], now: NOW_MS });
        allowed.setRequest(makeMockRdapRequest({
            domain: 'example.com',
            source: 'rdap',
            expirationDate: '2027-01-01T00:00:00.000Z',
            statuses: ['client-transfer-prohibited']
        }));
        assert.equal(await allowed.isValid$(), true);

        allowed.setRequest(makeMockRdapRequest({
            domain: 'example.com',
            source: 'rdap',
            expirationDate: '2027-01-01T00:00:00.000Z',
            statuses: ['active']
        }));
        assert.equal(await allowed.isValid$(), false);
        assert.match(await allowed.errorMessage$(), /status mismatch/);
    });

    it('verifies expectedNameservers case-insensitively without trailing dots', async () => {
        const v = new HasValidDomain({
            requireExpirationDate: false,
            expectedNameservers: ['NS1.EXAMPLE.LV.', 'ns2.example.lv'],
            now: NOW_MS
        });

        v.setRequest(makeMockRdapRequest({
            domain: 'example.lv',
            source: 'whois',
            statuses: ['active'],
            nameservers: ['ns1.example.lv', 'ns2.example.lv.']
        }));
        assert.equal(await v.isValid$(), true);

        v.setRequest(makeMockRdapRequest({
            domain: 'example.lv',
            source: 'whois',
            statuses: ['active'],
            nameservers: ['ns1.example.lv']
        }));
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /ns2\.example\.lv/);
    });

    it('fails cleanly when request lacks getDomainInfo$()', async () => {
        const v = new HasValidDomain({ now: NOW_MS });
        v.setRequest({});
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /getDomainInfo\$/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasValidDomain({ minDaysRemaining: -5 }), /minDaysRemaining/);
        assert.throws(() => new HasValidDomain({ allowedStatuses: [''] }), /non-empty strings/);
        assert.throws(() => new HasValidDomain({ forbiddenStatuses: [123] }), /non-empty strings/);
        assert.throws(() => new HasValidDomain({ expectedNameservers: [''] }), /non-empty strings/);
    });
});
