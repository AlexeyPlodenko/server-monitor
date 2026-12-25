import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasValidSslCertificate from './HasValidSslCertificate.js';

const NOW_ISO = '2026-06-01T00:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function makeCert({
    cn = 'example.com',
    san = 'DNS:example.com, DNS:www.example.com',
    issuerO = "Let's Encrypt",
    issuerCN = 'R11',
    validFrom = '2026-04-01T00:00:00.000Z',
    validTo = '2026-07-01T00:00:00.000Z',
    fingerprint256 = 'AA:BB:CC',
    issuerCertificate = null
} = {}) {
    const cert = {
        subject: { CN: cn },
        subjectaltname: san,
        issuer: { O: issuerO, CN: issuerCN },
        valid_from: new Date(validFrom).toUTCString(),
        valid_to: new Date(validTo).toUTCString(),
        fingerprint256
    };
    if (issuerCertificate) {
        cert.issuerCertificate = issuerCertificate;
    }
    return cert;
}

function makeMockRequest({ url = 'https://example.com', hostname = null, tlsInfo = null } = {}) {
    return {
        getUrl: () => url,
        ...(hostname ? { getHostname: () => hostname } : {}),
        getTlsInfo$: async () => tlsInfo
    };
}

describe('HasValidSslCertificate', () => {
    it('passes for a valid authorized certificate with sufficient lifetime', async () => {
        const validator = new HasValidSslCertificate({ minDaysRemaining: 14, now: NOW_MS });
        validator.setRequest(makeMockRequest({
            tlsInfo: {
                authorized: true,
                authorizationError: null,
                protocol: 'TLSv1.3',
                certificate: makeCert()
            }
        }));

        assert.equal(await validator.isValid$(), true);
    });

    it('fails when request driver lacks getTlsInfo$()', async () => {
        const validator = new HasValidSslCertificate({ now: NOW_MS });
        validator.setRequest({ getUrl: () => 'https://example.com' });

        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /getTlsInfo\$/);
    });

    it('fails when endpoint returns null TLS info (plain HTTP)', async () => {
        const validator = new HasValidSslCertificate({ now: NOW_MS });
        validator.setRequest(makeMockRequest({ url: 'http://example.com', tlsInfo: null }));

        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /No TLS certificate/);
    });

    it('fails when certificate is expiring below minDaysRemaining', async () => {
        const validator = new HasValidSslCertificate({ minDaysRemaining: 40, now: NOW_MS });
        validator.setRequest(makeMockRequest({
            tlsInfo: {
                authorized: true,
                protocol: 'TLSv1.3',
                certificate: makeCert({ validTo: '2026-07-01T00:00:00.000Z' }) // 30 days remaining
            }
        }));

        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /expires in 30\.0 day\(s\)/);
    });

    it('fails when certificate is already expired or not yet valid', async () => {
        const expired = new HasValidSslCertificate({ now: NOW_MS });
        expired.setRequest(makeMockRequest({
            tlsInfo: {
                authorized: true,
                protocol: 'TLSv1.3',
                certificate: makeCert({ validFrom: '2025-01-01T00:00:00Z', validTo: '2026-05-20T00:00:00Z' })
            }
        }));
        assert.equal(await expired.isValid$(), false);
        assert.match(await expired.errorMessage$(), /expired 12\.0 day\(s\) ago/);

        const future = new HasValidSslCertificate({ now: NOW_MS });
        future.setRequest(makeMockRequest({
            tlsInfo: {
                authorized: true,
                protocol: 'TLSv1.3',
                certificate: makeCert({ validFrom: '2026-06-10T00:00:00Z', validTo: '2026-09-10T00:00:00Z' })
            }
        }));
        assert.equal(await future.isValid$(), false);
        assert.match(await future.errorMessage$(), /not yet valid/);
    });

    it('enforces requireAuthorized true by default and allows override', async () => {
        const tlsInfo = {
            authorized: false,
            authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT',
            protocol: 'TLSv1.3',
            certificate: makeCert()
        };

        const strict = new HasValidSslCertificate({ now: NOW_MS });
        strict.setRequest(makeMockRequest({ tlsInfo }));
        assert.equal(await strict.isValid$(), false);
        assert.match(await strict.errorMessage$(), /DEPTH_ZERO_SELF_SIGNED_CERT/);

        const lenient = new HasValidSslCertificate({ requireAuthorized: false, now: NOW_MS });
        lenient.setRequest(makeMockRequest({ tlsInfo }));
        assert.equal(await lenient.isValid$(), true);
    });

    it('verifies hostname, wildcard SAN, mismatch, and expectedHostname override', async () => {
        const wildcardCert = makeCert({ cn: '*.example.com', san: 'DNS:*.example.com' });

        const ok = new HasValidSslCertificate({ now: NOW_MS });
        ok.setRequest(makeMockRequest({
            url: 'https://api.example.com',
            tlsInfo: { authorized: true, protocol: 'TLSv1.3', certificate: wildcardCert }
        }));
        assert.equal(await ok.isValid$(), true);

        const mismatch = new HasValidSslCertificate({ now: NOW_MS });
        mismatch.setRequest(makeMockRequest({
            url: 'https://other.org',
            tlsInfo: { authorized: true, protocol: 'TLSv1.3', certificate: wildcardCert }
        }));
        assert.equal(await mismatch.isValid$(), false);
        assert.match(await mismatch.errorMessage$(), /hostname mismatch/i);

        const override = new HasValidSslCertificate({ expectedHostname: 'sub.example.com', now: NOW_MS });
        override.setRequest(makeMockRequest({
            url: 'https://203.0.113.10',
            tlsInfo: { authorized: true, protocol: 'TLSv1.3', certificate: wildcardCert }
        }));
        assert.equal(await override.isValid$(), true);
    });

    it('enforces minTlsVersion', async () => {
        const v = new HasValidSslCertificate({ minTlsVersion: 'TLSv1.2', now: NOW_MS });
        v.setRequest(makeMockRequest({
            tlsInfo: { authorized: true, protocol: 'TLSv1.1', certificate: makeCert() }
        }));
        assert.equal(await v.isValid$(), false);
        assert.match(await v.errorMessage$(), /TLS protocol version too low/);

        v.setRequest(makeMockRequest({
            tlsInfo: { authorized: true, protocol: 'TLSv1.2', certificate: makeCert() }
        }));
        assert.equal(await v.isValid$(), true);
    });

    it('checks expectedIssuer using string or RegExp', async () => {
        const tlsInfo = { authorized: true, protocol: 'TLSv1.3', certificate: makeCert({ issuerO: "Let's Encrypt", issuerCN: 'R11' }) };

        const matchStr = new HasValidSslCertificate({ expectedIssuer: "let's encrypt", now: NOW_MS });
        matchStr.setRequest(makeMockRequest({ tlsInfo }));
        assert.equal(await matchStr.isValid$(), true);

        const matchRegex = new HasValidSslCertificate({ expectedIssuer: /^R11$/g, now: NOW_MS });
        matchRegex.setRequest(makeMockRequest({ tlsInfo }));
        assert.equal(await matchRegex.isValid$(), true);
        assert.equal(await matchRegex.isValid$(), true);

        const failStr = new HasValidSslCertificate({ expectedIssuer: 'DigiCert', now: NOW_MS });
        failStr.setRequest(makeMockRequest({ tlsInfo }));
        assert.equal(await failStr.isValid$(), false);
        assert.match(await failStr.errorMessage$(), /issuer mismatch/i);
    });

    it('checks certificate chain expiry safely when root is self-referential', async () => {
        const root = makeCert({
            cn: 'Root CA',
            validFrom: '2020-01-01T00:00:00Z',
            validTo: '2030-01-01T00:00:00Z',
            fingerprint256: 'ROOT:FP'
        });
        root.issuerCertificate = root; // cycle

        const intermediate = makeCert({
            cn: 'Expiring Intermediate',
            validFrom: '2024-01-01T00:00:00Z',
            validTo: '2026-06-05T00:00:00Z', // 4 days left
            fingerprint256: 'INT:FP',
            issuerCertificate: root
        });

        const leaf = makeCert({
            validTo: '2026-08-30T00:00:00Z',
            fingerprint256: 'LEAF:FP',
            issuerCertificate: intermediate
        });

        const validator = new HasValidSslCertificate({
            minDaysRemaining: 14,
            checkChainExpiry: true,
            minChainDaysRemaining: 10,
            now: NOW_MS
        });
        validator.setRequest(makeMockRequest({
            tlsInfo: { authorized: true, protocol: 'TLSv1.3', certificate: leaf }
        }));

        assert.equal(await validator.isValid$(), false);
        assert.match(await validator.errorMessage$(), /Expiring Intermediate/);

        const passValidator = new HasValidSslCertificate({
            minDaysRemaining: 14,
            checkChainExpiry: true,
            minChainDaysRemaining: 2,
            now: NOW_MS
        });
        passValidator.setRequest(makeMockRequest({
            tlsInfo: { authorized: true, protocol: 'TLSv1.3', certificate: leaf }
        }));
        assert.equal(await passValidator.isValid$(), true);
    });

    it('validates constructor options and rejects invalid now clock', async () => {
        assert.throws(() => new HasValidSslCertificate({ minDaysRemaining: -1 }), /minDaysRemaining/);
        assert.throws(() => new HasValidSslCertificate({ minTlsVersion: 'SSLv3' }), /minTlsVersion/);
        assert.throws(() => new HasValidSslCertificate({ expectedIssuer: 123 }), /expectedIssuer/);
        assert.throws(() => new HasValidSslCertificate({ minChainDaysRemaining: NaN }), /minChainDaysRemaining/);

        const badClock = new HasValidSslCertificate({ now: NaN });
        badClock.setRequest(makeMockRequest({
            tlsInfo: { authorized: true, protocol: 'TLSv1.3', certificate: makeCert() }
        }));
        await assert.rejects(async () => { await badClock.isValid$(); }, /finite timestamp/);
    });
});
