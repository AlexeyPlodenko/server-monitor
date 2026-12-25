import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    expandIpv6Groups,
    extractTlsInfo,
    formatDate,
    normalizeDomainStatus,
    normalizeHost,
    now,
    prettyPrintObject,
    resolveNowMs
} from './helpers.js';

describe('helpers', () => {
    describe('formatDate', () => {
        it('formats a date to YYYY-MM-DD HH:mm:ss format', () => {
            const date = new Date(2026, 7, 9, 13, 5, 20); // 2026-08-09 13:05:20 local time
            const formatted = formatDate(date);
            assert.match(formatted, /^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}$/);
            assert.ok(formatted.includes('2026-08-09'));
        });
    });

    describe('prettyPrintObject', () => {
        it('formats an object into a readable string', () => {
            const obj = { foo: 'bar', baz: 123 };
            const result = prettyPrintObject(obj);
            assert.ok(result.includes("foo: 'bar'"));
            assert.ok(result.includes('baz: 123'));
        });
    });

    describe('now', () => {
        it('returns a Date instance representing current time', () => {
            const before = Date.now();
            const current = now();
            const after = Date.now();
            assert.ok(current instanceof Date);
            assert.ok(current.getTime() >= before && current.getTime() <= after);
        });
    });

    describe('normalizeHost', () => {
        it('lowercases, trims whitespace, strips trailing dot, and handles nullish input', () => {
            assert.equal(normalizeHost('  NS1.EXAMPLE.COM.  '), 'ns1.example.com');
            assert.equal(normalizeHost('Example.LV'), 'example.lv');
            assert.equal(normalizeHost(null), '');
            assert.equal(normalizeHost(undefined), '');
        });
    });

    describe('normalizeDomainStatus', () => {
        it('normalizes camelCase, hyphenated, underscored, and multi-space status strings', () => {
            assert.equal(normalizeDomainStatus('clientTransferProhibited'), 'client transfer prohibited');
            assert.equal(normalizeDomainStatus('client-transfer-prohibited'), 'client transfer prohibited');
            assert.equal(normalizeDomainStatus('server_hold'), 'server hold');
            assert.equal(normalizeDomainStatus('  Pending   Delete  '), 'pending delete');
            assert.equal(normalizeDomainStatus(null), '');
        });
    });

    describe('resolveNowMs', () => {
        it('resolves number, Date, and function clocks', () => {
            const ts = Date.UTC(2026, 5, 1);
            assert.equal(resolveNowMs(ts), ts);
            assert.equal(resolveNowMs(new Date(ts)), ts);
            assert.equal(resolveNowMs(() => ts), ts);
            assert.equal(resolveNowMs(() => new Date(ts)), ts);
        });

        it('throws on non-finite or unparseable clock values', () => {
            assert.throws(() => resolveNowMs(NaN, 'MyCheck'), /MyCheck option "now" must resolve to a finite timestamp/);
            assert.throws(() => resolveNowMs(Infinity), /finite timestamp/);
            assert.throws(() => resolveNowMs('not-a-date'), /finite timestamp/);
            assert.throws(() => resolveNowMs(() => NaN), /finite timestamp/);
        });
    });

    describe('extractTlsInfo', () => {
        it('extracts full metadata for authorized and unauthorized TLS sockets', () => {
            const authInfo = extractTlsInfo({
                authorized: true,
                authorizationError: null,
                getProtocol: () => 'TLSv1.3',
                getCipher: () => ({ name: 'TLS_AES_256_GCM_SHA384' }),
                getPeerCertificate: (detailed) => {
                    assert.equal(detailed, true);
                    return { subject: { CN: 'example.com' } };
                }
            });
            assert.deepEqual(authInfo, {
                authorized: true,
                authorizationError: null,
                protocol: 'TLSv1.3',
                cipher: { name: 'TLS_AES_256_GCM_SHA384' },
                certificate: { subject: { CN: 'example.com' } }
            });

            const unauthInfo = extractTlsInfo({
                authorized: false,
                authorizationError: 'CERT_HAS_EXPIRED',
                getProtocol: () => 'TLSv1.2',
                getCipher: () => null,
                getPeerCertificate: () => ({})
            });
            assert.deepEqual(unauthInfo, {
                authorized: false,
                authorizationError: 'CERT_HAS_EXPIRED',
                protocol: 'TLSv1.2',
                cipher: null,
                certificate: null
            });
        });

        it('handles minimal socket objects lacking TLS helper methods', () => {
            assert.deepEqual(extractTlsInfo({}), {
                authorized: false,
                authorizationError: null,
                protocol: null,
                cipher: null,
                certificate: null
            });
        });
    });

    describe('expandIpv6Groups', () => {
        it('expands full, compressed, and IPv4-mapped IPv6 addresses into 8 hex groups', () => {
            assert.deepEqual(expandIpv6Groups('2001:0db8:0000:0000:0000:0000:0000:0001'), [
                '2001', '0db8', '0000', '0000', '0000', '0000', '0000', '0001'
            ]);
            assert.deepEqual(expandIpv6Groups('::1'), [
                '0000', '0000', '0000', '0000', '0000', '0000', '0000', '0001'
            ]);
            assert.deepEqual(expandIpv6Groups('2001:db8::1'), [
                '2001', '0db8', '0000', '0000', '0000', '0000', '0000', '0001'
            ]);
            assert.deepEqual(expandIpv6Groups('::ffff:192.0.2.1'), [
                '0000', '0000', '0000', '0000', '0000', 'ffff', 'c000', '0201'
            ]);
        });

        it('throws on IPv4 or invalid address strings', () => {
            assert.throws(() => expandIpv6Groups('192.0.2.1'), /Invalid IPv6/);
            assert.throws(() => expandIpv6Groups('not-an-ip'), /Invalid IPv6/);
        });
    });
});
