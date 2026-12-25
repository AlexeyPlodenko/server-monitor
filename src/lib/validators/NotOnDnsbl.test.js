import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import NotOnDnsbl from './NotOnDnsbl.js';

function makeMockDnsRequest({ hostname = 'example.com', ip = null, responses = {} } = {}) {
    return {
        getHostname: () => hostname,
        getIp: () => ip,
        resolve$: async (type, hostnameOverride = null) => {
            const host = hostnameOverride || hostname;
            const key = `${host}:${type}`;
            if (Object.prototype.hasOwnProperty.call(responses, key)) {
                return { hostname: host, recordType: type, records: responses[key], errorCode: null };
            }
            return { hostname: host, recordType: type, records: [], errorCode: 'NXDOMAIN' };
        }
    };
}

describe('NotOnDnsbl', () => {
    it('reverses IPv4 and IPv6 addresses per RFC 5782', () => {
        assert.equal(NotOnDnsbl.reverseIp('203.0.113.42'), '42.113.0.203');
        assert.equal(
            NotOnDnsbl.reverseIp('2001:db8::1'),
            '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2'
        );
        assert.equal(
            NotOnDnsbl.reverseIp('::ffff:192.0.2.1'),
            '1.0.2.0.0.0.0.c.f.f.f.f.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0'
        );
        assert.throws(() => NotOnDnsbl.reverseIp('not-an-ip'), /Invalid IP/);
    });

    it('passes when resolved A-record IP is not listed on any DNSBL zone', async () => {
        const validator = new NotOnDnsbl({ zones: ['zen.spamhaus.org', 'bl.spamcop.net'] });
        validator.setRequest(makeMockDnsRequest({
            responses: { 'example.com:A': ['203.0.113.10'] }
        }));

        assert.equal(await validator.isValid$(), true);
    });

    it('fails with return code and TXT reason when IP is listed', async () => {
        const validator = new NotOnDnsbl({ zones: ['zen.spamhaus.org'] });
        validator.setRequest(makeMockDnsRequest({
            ip: '203.0.113.5',
            responses: {
                '5.113.0.203.zen.spamhaus.org:A': ['127.0.0.2'],
                '5.113.0.203.zen.spamhaus.org:TXT': [['https://www.spamhaus.org/sbl/query/SBL123']]
            }
        }));

        assert.equal(await validator.isValid$(), false);
        const msg = await validator.errorMessage$();
        assert.match(msg, /203\.0\.113\.5 on zen\.spamhaus\.org \(127\.0\.0\.2 - https:\/\/www\.spamhaus\.org\/sbl\/query\/SBL123\)/);
    });

    it('omits TXT lookup when includeTxtReason is false', async () => {
        let txtQueried = false;
        const validator = new NotOnDnsbl({ zones: ['bl.spamcop.net'], ip: '203.0.113.9', includeTxtReason: false });
        validator.setRequest({
            getHostname: () => 'example.com',
            getIp: () => null,
            resolve$: async (type, host) => {
                if (type === 'TXT') {
                    txtQueried = true;
                }
                if (host === '9.113.0.203.bl.spamcop.net' && type === 'A') {
                    return { hostname: host, recordType: type, records: ['127.0.0.2'], errorCode: null };
                }
                return { hostname: host, recordType: type, records: [], errorCode: 'ENOTFOUND' };
            }
        });

        assert.equal(await validator.isValid$(), false);
        assert.equal(txtQueried, false);
    });

    it('distinguishes Spamhaus open-resolver block (127.255.255.254) from blacklist listings', async () => {
        const req = makeMockDnsRequest({
            ip: '203.0.113.10',
            responses: { '10.113.0.203.zen.spamhaus.org:A': ['127.255.255.254'] }
        });

        const strict = new NotOnDnsbl({ zones: ['zen.spamhaus.org'] }).setRequest(req);
        assert.equal(await strict.isValid$(), false);
        assert.match(await strict.errorMessage$(), /public\/open resolver rejected/);

        const tolerant = new NotOnDnsbl({ zones: ['zen.spamhaus.org'], failOnZoneError: false }).setRequest(req);
        assert.equal(await tolerant.isValid$(), true);
    });

    it('respects ignoreReturnCodes', async () => {
        const validator = new NotOnDnsbl({
            zones: ['zen.spamhaus.org'],
            ip: '203.0.113.10',
            ignoreReturnCodes: ['127.0.0.10']
        });
        validator.setRequest(makeMockDnsRequest({
            responses: { '10.113.0.203.zen.spamhaus.org:A': ['127.0.0.10'] }
        }));

        assert.equal(await validator.isValid$(), true);
    });

    it('supports domain mode cleanly', async () => {
        const clean = new NotOnDnsbl({ mode: 'domain', zones: ['dbl.spamhaus.org'] });
        clean.setRequest(makeMockDnsRequest({ hostname: 'example.com' }));
        assert.equal(await clean.isValid$(), true);

        const listed = new NotOnDnsbl({ mode: 'domain', zones: ['dbl.spamhaus.org'] });
        listed.setRequest(makeMockDnsRequest({
            hostname: 'bad.example',
            responses: {
                'bad.example.dbl.spamhaus.org:A': ['127.0.1.2'],
                'bad.example.dbl.spamhaus.org:TXT': [['Spam domain']]
            }
        }));
        assert.equal(await listed.isValid$(), false);
        assert.match(await listed.errorMessage$(), /bad\.example on dbl\.spamhaus\.org \(127\.0\.1\.2 - Spam domain\)/);
    });

    it('fails clearly when no A records exist for domain in IP mode', async () => {
        const validator = new NotOnDnsbl({ zones: ['bl.spamcop.net'] });
        validator.setRequest(makeMockDnsRequest({ hostname: 'missing.example' }));
        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /no A records found/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new NotOnDnsbl({ mode: 'url' }), /mode/);
        assert.throws(() => new NotOnDnsbl({ zones: [] }), /zones/);
        assert.throws(() => new NotOnDnsbl({ ip: 'not-an-ip' }), /invalid IP/);
        assert.throws(() => new NotOnDnsbl({ ip: [] }), /must not be an empty array/);
        assert.throws(() => new NotOnDnsbl({ ignoreReturnCodes: '127.0.0.2' }), /ignoreReturnCodes/);
    });
});
