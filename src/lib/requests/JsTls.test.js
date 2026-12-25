import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import JsTls from './JsTls.js';
import { createEphemeralSelfSignedCert } from '../../test-utils/ephemeralCert.js';

describe('JsTls', () => {
    let server;
    let port;
    let certPem;

    before(async () => {
        const cert = createEphemeralSelfSignedCert({
            commonName: 'tls-test.local',
            dnsNames: ['tls-test.local', 'localhost'],
            ipAddresses: ['127.0.0.1']
        });
        certPem = cert.certPem;

        server = tls.createServer({ key: cert.keyPem, cert: cert.certPem }, (socket) => {
            socket.on('error', () => {});
            socket.end();
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        port = server.address().port;
    });

    after(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    it('parses scheme default ports and bare host[:port] targets', () => {
        assert.equal(new JsTls('https://example.com').getPort(), 443);
        assert.equal(new JsTls('smtps://mail.example.com').getPort(), 465);
        assert.equal(new JsTls('imaps://mail.example.com').getPort(), 993);
        assert.equal(new JsTls('tls://example.com:8443').getPort(), 8443);
        assert.equal(new JsTls('example.com').getPort(), 443);
        assert.equal(new JsTls('example.com:9443').getPort(), 9443);
        assert.equal(new JsTls('::1').getHostname(), '::1');
        assert.equal(new JsTls('::1').getPort(), 443);
        assert.throws(() => new JsTls(''), /non-empty/);
    });

    it('connects and captures authorized TLS metadata when CA is trusted', async () => {
        const client = new JsTls(`tls://127.0.0.1:${port}`, { ca: certPem });
        assert.equal(client.getHostname(), '127.0.0.1');
        assert.equal(client.getPort(), port);

        const info = await client.getTlsInfo$();
        assert.equal(info.authorized, true);
        assert.equal(info.authorizationError, null);
        assert.ok(info.protocol && info.protocol.startsWith('TLSv'));
        assert.ok(info.cipher && info.cipher.name);
        assert.equal(info.certificate.subject.CN, 'tls-test.local');

        const loadTime = await client.getLoadTimeMs$();
        assert.ok(typeof loadTime === 'number' && loadTime >= 0);

        const cached = await client.load$();
        assert.equal(cached, info);
    });

    it('rejects untrusted self-signed certificate by default', async () => {
        const client = new JsTls(`tls://127.0.0.1:${port}`);
        await assert.rejects(async () => {
            await client.load$();
        });
    });

    it('allows inspecting untrusted certificate when rejectUnauthorized is false', async () => {
        const client = new JsTls(`tls://127.0.0.1:${port}`, { rejectUnauthorized: false, servername: null });
        const info = await client.getTlsInfo$();

        assert.equal(info.authorized, false);
        assert.ok(info.authorizationError);
        assert.equal(info.certificate.subject.CN, 'tls-test.local');
    });

    it('supports custom IP with SNI hostname', async () => {
        const client = new JsTls(`tls://tls-test.local:${port}`, {
            ip: '127.0.0.1',
            ca: certPem
        });
        assert.equal(client.getIp(), '127.0.0.1');

        const info = await client.getTlsInfo$();
        assert.equal(info.authorized, true);
        assert.equal(info.certificate.subject.CN, 'tls-test.local');
    });

    it('supports string IP passed as options', () => {
        const client = new JsTls('https://example.com', '127.0.0.1');
        assert.equal(client.getIp(), '127.0.0.1');
        assert.deepEqual(client.getOptions(), { ip: '127.0.0.1' });
    });

    it('rejects on connection failure', async () => {
        const client = new JsTls('tls://127.0.0.1:59998', { timeout: 2000 });
        await assert.rejects(async () => {
            await client.load$();
        });
    });
});
