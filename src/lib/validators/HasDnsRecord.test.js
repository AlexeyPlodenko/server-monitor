import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasDnsRecord from './HasDnsRecord.js';

function makeMockDnsRequest(recordsByKey = {}, defaultErrorCode = 'ENODATA') {
    return {
        getHostname: () => 'example.com',
        resolve$: async (type, hostnameOverride = null) => {
            const host = hostnameOverride || 'example.com';
            const key = `${host}:${type}`;
            if (Object.prototype.hasOwnProperty.call(recordsByKey, key)) {
                return { hostname: host, recordType: type, records: recordsByKey[key], errorCode: null };
            }
            if (Object.prototype.hasOwnProperty.call(recordsByKey, type)) {
                return { hostname: host, recordType: type, records: recordsByKey[type], errorCode: null };
            }
            return { hostname: host, recordType: type, records: [], errorCode: defaultErrorCode };
        }
    };
}

describe('HasDnsRecord', () => {
    it('passes default non-empty check and fails on empty with errorCode', async () => {
        const v = new HasDnsRecord('A');
        v.setRequest(makeMockDnsRequest({ A: ['203.0.113.10'] }));
        assert.equal(await v.isValid$(), true);

        v.setRequest(makeMockDnsRequest({}, 'ENOTFOUND'));
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /ENOTFOUND/);
    });

    it('uses exact equality for IP addresses (no substring false positives)', async () => {
        const v = new HasDnsRecord('A', { includes: '1.2.3.4' });
        v.setRequest(makeMockDnsRequest({ A: ['11.2.3.40'] }));
        assert.equal(await v.isValid$(), false);

        v.setRequest(makeMockDnsRequest({ A: ['1.2.3.4', '11.2.3.40'] }));
        assert.equal(await v.isValid$(), true);
    });

    it('supports substring matching for TXT records and hostname override', async () => {
        const spf = new HasDnsRecord('TXT', { includes: 'v=spf1' });
        spf.setRequest(makeMockDnsRequest({ TXT: [['v=spf1 include:_spf.google.com', ' ~all']] }));
        assert.equal(await spf.isValid$(), true);

        const dmarc = new HasDnsRecord('TXT', {
            hostname: '_dmarc.example.com',
            includes: 'v=DMARC1',
            matches: /p=(quarantine|reject)/
        });
        dmarc.setRequest(makeMockDnsRequest({
            '_dmarc.example.com:TXT': [['v=DMARC1; p=reject; rua=mailto:dmarc@example.com']]
        }));
        assert.equal(await dmarc.isValid$(), true);
    });

    it('matches MX, CAA, SRV, and SOA records by string or object', async () => {
        const req = makeMockDnsRequest({
            MX: [
                { priority: 10, exchange: 'mail1.example.com.' },
                { priority: 20, exchange: 'mail2.example.com' }
            ],
            CAA: [{ critical: 0, issue: 'letsencrypt.org' }],
            SRV: [{ priority: 10, weight: 5, port: 5060, name: 'sip.example.com' }],
            SOA: [{ nsname: 'ns1.example.com', hostmaster: 'hostmaster.example.com', serial: 2026122501 }]
        });

        const mxStr = new HasDnsRecord('MX', { includes: 'mail1.example.com' }).setRequest(req);
        assert.equal(await mxStr.isValid$(), true);

        const mxObj = new HasDnsRecord('MX', { includes: { priority: 20, exchange: 'mail2.example.com' } }).setRequest(req);
        assert.equal(await mxObj.isValid$(), true);

        const mxWrongPrio = new HasDnsRecord('MX', { includes: { priority: 5, exchange: 'mail1.example.com' } }).setRequest(req);
        assert.equal(await mxWrongPrio.isValid$(), false);

        const caa = new HasDnsRecord('CAA', { includes: { critical: 0, issue: 'letsencrypt.org' } }).setRequest(req);
        assert.equal(await caa.isValid$(), true);

        const srv = new HasDnsRecord('SRV', { includes: { port: 5060, name: 'sip.example.com' } }).setRequest(req);
        assert.equal(await srv.isValid$(), true);

        const soa = new HasDnsRecord('SOA', { includes: 'ns1.example.com' }).setRequest(req);
        assert.equal(await soa.isValid$(), true);
    });

    it('enforces exact record sets (detecting missing and unexpected records)', async () => {
        const exact = new HasDnsRecord('NS', { exact: ['ns1.example.com.', 'ns2.example.com'] });

        exact.setRequest(makeMockDnsRequest({ NS: ['NS2.EXAMPLE.COM', 'ns1.example.com'] }));
        assert.equal(await exact.isValid$(), true);

        exact.setRequest(makeMockDnsRequest({ NS: ['ns1.example.com'] }));
        assert.equal(await exact.isValid$(), false);
        assert.match(await exact.errorMessage$(), /missing: \[ns2\.example\.com\]/);

        exact.setRequest(makeMockDnsRequest({ NS: ['ns1.example.com', 'ns2.example.com', 'ns3.evil.test'] }));
        assert.equal(await exact.isValid$(), false);
        assert.match(await exact.errorMessage$(), /unexpected: \[ns3\.evil\.test\]/);

        const exactMx = new HasDnsRecord('MX', { exact: ['10  mail1.example.com', 'mail2.example.com'] });
        exactMx.setRequest(makeMockDnsRequest({
            MX: [
                { priority: 10, exchange: 'mail1.example.com' },
                { priority: 20, exchange: 'mail2.example.com' }
            ]
        }));
        assert.equal(await exactMx.isValid$(), true);

        const exactCaa = new HasDnsRecord('CAA', { exact: ['letsencrypt.org'] });
        exactCaa.setRequest(makeMockDnsRequest({ CAA: [{ critical: 0, issue: 'letsencrypt.org' }] }));
        assert.equal(await exactCaa.isValid$(), true);
    });

    it('allows empty records for minCount: 0 and excludes, and handles null/empty expectation objects', async () => {
        const minZero = new HasDnsRecord('AAAA', { minCount: 0 }).setRequest(makeMockDnsRequest({}));
        assert.equal(await minZero.isValid$(), true);

        const excludesEmpty = new HasDnsRecord('A', { excludes: '1.2.3.4' }).setRequest(makeMockDnsRequest({}));
        assert.equal(await excludesEmpty.isValid$(), true);

        const nullCaa = new HasDnsRecord('CAA', { includes: [null] }).setRequest(makeMockDnsRequest({
            CAA: [{ critical: 0, issue: 'letsencrypt.org' }]
        }));
        assert.equal(await nullCaa.isValid$(), false);

        const emptyObjMx = new HasDnsRecord('MX', { includes: [{}] }).setRequest(makeMockDnsRequest({
            MX: [{ priority: 10, exchange: 'mail.example.com' }]
        }));
        assert.equal(await emptyObjMx.isValid$(), false);
    });

    it('enforces excludes, minCount, maxCount, and allowEmpty', async () => {
        const req = makeMockDnsRequest({ A: ['203.0.113.10', '203.0.113.11'] });

        const ex = new HasDnsRecord('A', { excludes: '203.0.113.11' }).setRequest(req);
        assert.equal(await ex.isValid$(), false);
        assert.match(await ex.errorMessage$(), /Forbidden A record/);

        const minFail = new HasDnsRecord('A', { minCount: 3 }).setRequest(req);
        assert.equal(await minFail.isValid$(), false);

        const maxFail = new HasDnsRecord('A', { maxCount: 1 }).setRequest(req);
        assert.equal(await maxFail.isValid$(), false);

        const emptyOk = new HasDnsRecord('AAAA', { allowEmpty: true }).setRequest(makeMockDnsRequest({}));
        assert.equal(await emptyOk.isValid$(), true);

        const zeroMaxOk = new HasDnsRecord('CNAME', { maxCount: 0 }).setRequest(makeMockDnsRequest({}));
        assert.equal(await zeroMaxOk.isValid$(), true);
    });

    it('fails cleanly when request lacks resolve$()', async () => {
        const v = new HasDnsRecord('A');
        v.setRequest({});
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /resolve\$/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasDnsRecord('INVALID'), /Unsupported DNS record type/);
        assert.throws(() => new HasDnsRecord('A', { exact: '1.2.3.4' }), /must be an array/);
        assert.throws(() => new HasDnsRecord('TXT', { matches: 'spf' }), /RegExp/);
        assert.throws(() => new HasDnsRecord('A', { minCount: 3, maxCount: 1 }), /cannot exceed/);
        assert.throws(() => new HasDnsRecord('A', { minCount: -1 }), /non-negative integer/);
    });
});
