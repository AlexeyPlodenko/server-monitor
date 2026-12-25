import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createEphemeralSelfSignedCert } from './ephemeralCert.js';

describe('ephemeralCert', () => {
    it('creates a valid self-signed X.509v3 certificate with DNS and IPv4/IPv6 SANs', () => {
        const { keyPem, certPem } = createEphemeralSelfSignedCert({
            commonName: 'unit-test.local',
            dnsNames: ['unit-test.local', '*.unit-test.local'],
            ipAddresses: ['127.0.0.1', '::ffff:192.0.2.1']
        });

        assert.match(keyPem, /-----BEGIN PRIVATE KEY-----/);
        assert.match(certPem, /-----BEGIN CERTIFICATE-----/);

        const cert = new crypto.X509Certificate(certPem);
        assert.equal(cert.subject, 'CN=unit-test.local');
        assert.equal(cert.issuer, 'CN=unit-test.local');
        assert.equal(cert.ca, true);
        assert.equal(cert.checkHost('sub.unit-test.local'), '*.unit-test.local');
        assert.equal(cert.checkIP('127.0.0.1'), '127.0.0.1');
        assert.equal(cert.checkIP('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
        assert.equal(cert.verify(cert.publicKey), true);
    });

    it('encodes GeneralizedTime validity dates for year >= 2050', () => {
        const { certPem } = createEphemeralSelfSignedCert({
            commonName: 'future.local',
            dnsNames: ['future.local'],
            ipAddresses: [],
            validFrom: new Date('2026-01-01T00:00:00Z'),
            validTo: new Date('2055-06-15T12:00:00Z')
        });

        const cert = new crypto.X509Certificate(certPem);
        assert.equal(new Date(cert.validFrom).toISOString(), '2026-01-01T00:00:00.000Z');
        assert.equal(new Date(cert.validTo).toISOString(), '2055-06-15T12:00:00.000Z');
    });

    it('throws on invalid IP address in ipAddresses SAN list', () => {
        assert.throws(
            () => createEphemeralSelfSignedCert({ ipAddresses: ['not-an-ip'] }),
            /Invalid IP address/
        );
    });
});
