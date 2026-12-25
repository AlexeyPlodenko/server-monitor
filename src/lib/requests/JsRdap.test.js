import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import JsRdap from './JsRdap.js';

describe('JsRdap', () => {
    beforeEach(() => {
        JsRdap.clearCaches();
    });

    it('normalizes domain from URL, strips www. by default, and supports overrides', () => {
        assert.equal(new JsRdap('https://www.example.com/page').getDomain(), 'example.com');
        assert.equal(new JsRdap('https://www.example.com', { stripWww: false }).getDomain(), 'www.example.com');
        assert.equal(new JsRdap('https://api.example.com', { domain: 'example.com' }).getDomain(), 'example.com');
        assert.equal(new JsRdap('example.lv.').getDomain(), 'example.lv');
        assert.throws(() => new JsRdap(''), /non-empty/);
    });

    it('discovers RDAP server from bootstrap JSON, caches bootstrap, and parses response', async () => {
        let bootstrapCalls = 0;
        const rdapCalls = [];

        const fetchJson$ = async (url) => {
            if (url === 'https://data.iana.org/rdap/dns.json') {
                bootstrapCalls++;
                return {
                    statusCode: 200,
                    json: {
                        services: [
                            [['com', 'net'], ['https://rdap.example-registry.test/']]
                        ]
                    }
                };
            }
            rdapCalls.push(url);
            return {
                statusCode: 200,
                json: {
                    events: [
                        { eventAction: 'registration', eventDate: '2020-01-15T00:00:00Z' },
                        { eventAction: 'expiration', eventDate: '2027-01-15T00:00:00Z' },
                        { eventAction: 'last changed', eventDate: '2026-01-15T00:00:00Z' }
                    ],
                    status: ['clientTransferProhibited'],
                    nameservers: [{ ldhName: 'NS1.EXAMPLE.COM.' }, { ldhName: 'ns2.example.com' }],
                    entities: [
                        {
                            roles: ['registrar'],
                            vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar Inc.']]]
                        }
                    ]
                }
            };
        };

        const first = new JsRdap('https://www.example.com', { fetchJson$ });
        const info = await first.getDomainInfo$();

        assert.equal(info.source, 'rdap');
        assert.equal(info.domain, 'example.com');
        assert.equal(info.expirationDate, '2027-01-15T00:00:00.000Z');
        assert.equal(info.registrationDate, '2020-01-15T00:00:00.000Z');
        assert.equal(info.lastChangedDate, '2026-01-15T00:00:00.000Z');
        assert.deepEqual(info.statuses, ['client transfer prohibited']);
        assert.deepEqual(info.nameservers, ['ns1.example.com', 'ns2.example.com']);
        assert.equal(info.registrar, 'Example Registrar Inc.');

        const second = new JsRdap('https://other.net', { fetchJson$ });
        await second.getDomainInfo$();

        assert.equal(bootstrapCalls, 1);
        assert.deepEqual(rdapCalls, [
            'https://rdap.example-registry.test/domain/example.com',
            'https://rdap.example-registry.test/domain/other.net'
        ]);
    });

    it('follows HTTP redirects when fetching RDAP from a real local server', async () => {
        const server = http.createServer((req, res) => {
            if (req.url === '/domain/example.com') {
                res.writeHead(302, { Location: '/final/example.com' });
                res.end();
            } else if (req.url === '/final/example.com') {
                res.writeHead(200, { 'content-type': 'application/rdap+json' });
                res.end(JSON.stringify({
                    events: [{ eventAction: 'expiration', eventDate: '2028-06-01T00:00:00Z' }],
                    status: ['active']
                }));
            } else {
                res.writeHead(404);
                res.end();
            }
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

        try {
            const { port } = server.address();
            const client = new JsRdap('https://example.com', {
                rdapServer: `http://127.0.0.1:${port}`
            });
            const info = await client.getDomainInfo$();

            assert.equal(info.source, 'rdap');
            assert.equal(info.expirationDate, '2028-06-01T00:00:00.000Z');
            assert.deepEqual(info.statuses, ['active']);
            assert.ok((await client.getLoadTimeMs$()) >= 0);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it('falls back to WHOIS referral when TLD is absent from RDAP bootstrap (e.g. .lv)', async () => {
        const whoisCalls = [];
        const fetchJson$ = async () => ({
            statusCode: 200,
            json: { services: [[['com'], ['https://rdap.example.test/']]] }
        });
        const queryWhois$ = async (server, query) => {
            whoisCalls.push({ server, query });
            if (server === 'whois.iana.org' && query === 'lv') {
                return 'domain: LV\nrefer: whois.nic.lv\n';
            }
            if (server === 'whois.nic.lv' && query === 'example.lv') {
                return [
                    '[Domain]',
                    'Domain: example.lv',
                    'Status: active',
                    '[Nservers]',
                    'Nserver: ns1.example.lv',
                    'Nserver: ns2.example.lv'
                ].join('\n');
            }
            throw new Error(`Unexpected WHOIS query: ${server} ${query}`);
        };

        const first = new JsRdap('https://example.lv', { fetchJson$, queryWhois$ });
        const info = await first.getDomainInfo$();

        assert.equal(info.source, 'whois');
        assert.equal(info.domain, 'example.lv');
        assert.equal(info.expirationDate, null);
        assert.deepEqual(info.statuses, ['active']);
        assert.deepEqual(info.nameservers, ['ns1.example.lv', 'ns2.example.lv']);

        // Second lookup should reuse cached whois.nic.lv referral
        const second = new JsRdap('https://example.lv', { fetchJson$, queryWhois$ });
        await second.getDomainInfo$();
        assert.equal(whoisCalls.filter((c) => c.server === 'whois.iana.org').length, 1);
    });

    it('parses standard WHOIS expiry date, EPP status URLs, nameservers, and registrar', () => {
        const raw = [
            'Domain Name: EXAMPLE.ORG',
            'Registrar: Example Registrar LLC',
            'Registry Expiry Date: 2027-09-10T12:00:00Z',
            'Domain Status: clientTransferProhibited https://icann.org/epp#clientTransferProhibited',
            'Name Server: NS1.EXAMPLE.ORG',
            'Name Server: NS2.EXAMPLE.ORG.'
        ].join('\n');

        const parsed = JsRdap.parseWhoisResponse(raw, 'example.org');
        assert.equal(parsed.source, 'whois');
        assert.equal(parsed.expirationDate, '2027-09-10T12:00:00.000Z');
        assert.equal(parsed.registrar, 'Example Registrar LLC');
        assert.deepEqual(parsed.statuses, ['client transfer prohibited']);
        assert.deepEqual(parsed.nameservers, ['ns1.example.org', 'ns2.example.org']);
    });

    it('throws when TLD has no RDAP server and whoisFallback is false', async () => {
        const fetchJson$ = async () => ({
            statusCode: 200,
            json: { services: [[['com'], ['https://rdap.example.test/']]] }
        });
        const client = new JsRdap('https://example.lv', { fetchJson$, whoisFallback: false });

        await assert.rejects(
            async () => { await client.getDomainInfo$(); },
            /whoisFallback is disabled/
        );
    });
});
