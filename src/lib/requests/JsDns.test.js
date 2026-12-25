import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JsDns, { SUPPORTED_RECORD_TYPES } from './JsDns.js';

function createMockResolver(handlers = {}) {
    const calls = [];
    const makeMethod = (name) => async (host) => {
        calls.push({ method: name, host });
        if (handlers[name]) {
            return handlers[name](host);
        }
        const err = new Error(`No data for ${name} ${host}`);
        err.code = 'ENODATA';
        throw err;
    };

    return {
        calls,
        resolve4: makeMethod('resolve4'),
        resolve6: makeMethod('resolve6'),
        resolveCname: makeMethod('resolveCname'),
        resolveMx: makeMethod('resolveMx'),
        resolveTxt: makeMethod('resolveTxt'),
        resolveNs: makeMethod('resolveNs'),
        resolveCaa: makeMethod('resolveCaa'),
        resolveSoa: makeMethod('resolveSoa'),
        resolveSrv: makeMethod('resolveSrv'),
        resolvePtr: makeMethod('resolvePtr')
    };
}

describe('JsDns', () => {
    it('exports all supported record types', () => {
        assert.deepEqual(SUPPORTED_RECORD_TYPES, ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'CAA', 'SOA', 'SRV', 'PTR']);
    });

    it('parses hostnames from URLs, bare hostnames, and IP addresses', () => {
        const resolver = createMockResolver();
        assert.equal(new JsDns('https://example.com/path', { resolver }).getHostname(), 'example.com');
        assert.equal(new JsDns('dns://sub.example.com.', { resolver }).getHostname(), 'sub.example.com');
        assert.equal(new JsDns('example.com', { resolver }).getHostname(), 'example.com');
        assert.equal(new JsDns('203.0.113.10', { resolver }).getHostname(), '203.0.113.10');
        assert.throws(() => new JsDns('', { resolver }), /non-empty/);
    });

    it('resolves all supported DNS record types and wraps SOA in an array', async () => {
        const resolver = createMockResolver({
            resolve4: () => ['203.0.113.10'],
            resolve6: () => ['2001:db8::1'],
            resolveCname: () => ['target.example.com'],
            resolveMx: () => [{ exchange: 'mail.example.com', priority: 10 }],
            resolveTxt: () => [['v=spf1 -all']],
            resolveNs: () => ['ns1.example.com'],
            resolveCaa: () => [{ critical: 0, issue: 'letsencrypt.org' }],
            resolveSoa: () => ({ nsname: 'ns1.example.com', hostmaster: 'admin.example.com', serial: 2026122501 }),
            resolveSrv: () => [{ name: 'sip.example.com', port: 5060, priority: 10, weight: 5 }],
            resolvePtr: () => ['host.example.com']
        });

        const client = new JsDns('https://example.com', { resolver });

        assert.deepEqual((await client.resolve$('A')).records, ['203.0.113.10']);
        assert.deepEqual((await client.resolve$('AAAA')).records, ['2001:db8::1']);
        assert.deepEqual((await client.resolve$('CNAME')).records, ['target.example.com']);
        assert.deepEqual((await client.resolve$('MX')).records, [{ exchange: 'mail.example.com', priority: 10 }]);
        assert.deepEqual((await client.resolve$('TXT')).records, [['v=spf1 -all']]);
        assert.deepEqual((await client.resolve$('NS')).records, ['ns1.example.com']);
        assert.deepEqual((await client.resolve$('CAA')).records, [{ critical: 0, issue: 'letsencrypt.org' }]);
        assert.deepEqual((await client.resolve$('SOA')).records, [{ nsname: 'ns1.example.com', hostmaster: 'admin.example.com', serial: 2026122501 }]);
        assert.deepEqual((await client.resolve$('SRV')).records, [{ name: 'sip.example.com', port: 5060, priority: 10, weight: 5 }]);
        assert.deepEqual((await client.resolve$('PTR')).records, ['host.example.com']);

        const loadTime = await client.getLoadTimeMs$();
        assert.ok(typeof loadTime === 'number' && loadTime >= 0);
        assert.ok(typeof client.getTimings().dnsLookup === 'number');
    });

    it('caches results per (hostname, recordType) and supports hostnameOverride', async () => {
        const resolver = createMockResolver({
            resolveTxt: (host) => host.startsWith('_dmarc.') ? [['v=DMARC1; p=reject']] : [['v=spf1 -all']]
        });

        const client = new JsDns('example.com', { resolver });
        const first = await client.resolve$('txt');
        const second = await client.resolve$('TXT');
        const dmarc = await client.resolve$('TXT', '_dmarc.example.com');

        assert.equal(first, second);
        assert.deepEqual(dmarc.records, [['v=DMARC1; p=reject']]);
        assert.equal(resolver.calls.length, 2);
    });

    it('returns empty records with errorCode on ENODATA and ENOTFOUND', async () => {
        const resolver = createMockResolver({
            resolve4: () => {
                const err = new Error('not found');
                err.code = 'ENOTFOUND';
                throw err;
            },
            resolve6: () => {
                const err = new Error('no data');
                err.code = 'ENODATA';
                throw err;
            }
        });

        const client = new JsDns('missing.example.test', { resolver });
        const a = await client.resolve$('A');
        const aaaa = await client.resolve$('AAAA');

        assert.deepEqual(a, { hostname: 'missing.example.test', recordType: 'A', records: [], errorCode: 'ENOTFOUND' });
        assert.deepEqual(aaaa, { hostname: 'missing.example.test', recordType: 'AAAA', records: [], errorCode: 'ENODATA' });
    });

    it('propagates genuine resolver errors such as ETIMEOUT', async () => {
        const resolver = createMockResolver({
            resolve4: () => {
                const err = new Error('DNS timeout');
                err.code = 'ETIMEOUT';
                throw err;
            }
        });

        const client = new JsDns('example.com', { resolver });
        await assert.rejects(
            async () => { await client.resolve$('A'); },
            (err) => err.code === 'ETIMEOUT'
        );
    });

    it('rejects unsupported record types and invalid nameservers', async () => {
        const resolver = createMockResolver();
        const client = new JsDns('example.com', { resolver });
        await assert.rejects(async () => { await client.resolve$('AXFR'); }, /Unsupported DNS record type/);

        assert.throws(() => new JsDns('example.com', { nameservers: [] }), /non-empty array/);
        assert.throws(() => new JsDns('example.com', { nameservers: [''] }), /non-empty strings/);
        assert.doesNotThrow(() => new JsDns('example.com', { nameservers: ['1.1.1.1', '8.8.8.8'] }));
    });
});
