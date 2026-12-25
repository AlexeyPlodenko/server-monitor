import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import JsConnect from './JsConnect.js';
import { createEphemeralSelfSignedCert } from '../../test-utils/ephemeralCert.js';

describe('JsConnect', () => {
    let server;
    let baseUrl;

    before(async () => {
        server = http.createServer((req, res) => {
            if (req.url === '/connect-test') {
                res.writeHead(204, { 'x-health-check': 'ok' });
                res.end();
            } else {
                res.writeHead(404);
                res.end();
            }
        });

        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
    });

    after(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    it('connects to URL and extracts status code and headers without body text', async () => {
        const connector = new JsConnect(`${baseUrl}/connect-test`);
        assert.equal(connector.getUrl(), `${baseUrl}/connect-test`);

        const statusCode = await connector.getResponseStatusCode$();
        assert.equal(statusCode, 204);

        const text = await connector.getResponseText$();
        assert.equal(text, '');

        const headers = await connector.getResponseHeaders$();
        assert.equal(headers['x-health-check'], 'ok');

        const mimeType = await connector.getResponseMimeType$();
        assert.equal(mimeType, '');

        const loadTime = await connector.getLoadTimeMs$();
        assert.ok(typeof loadTime === 'number');
        assert.ok(loadTime >= 0);

        const timings = connector.getTimings();
        assert.ok(timings !== null);
        assert.ok(typeof timings.total === 'number');
    });

    it('connects using custom IP to resolve a domain', async () => {
        const port = server.address().port;
        // Hostname does not exist in DNS, but custom IP resolves to 127.0.0.1
        const customUrl = `http://custom-proxy-host.test:${port}/connect-test`;
        const connector = new JsConnect(customUrl, { ip: '127.0.0.1' });

        assert.equal(connector.getIp(), '127.0.0.1');
        assert.deepEqual(connector.getOptions(), { ip: '127.0.0.1' });

        const statusCode = await connector.getResponseStatusCode$();
        assert.equal(statusCode, 204);

        const timings = connector.getTimings();
        assert.ok(typeof timings.total === 'number');
    });

    it('supports string IP passed as options', async () => {
        const connector = new JsConnect('http://example.com', '127.0.0.1');
        assert.equal(connector.getIp(), '127.0.0.1');
        assert.deepEqual(connector.getOptions(), { ip: '127.0.0.1' });
    });

    it('rejects on connection failure', async () => {
        const connector = new JsConnect('http://127.0.0.1:59999/down');
        await assert.rejects(async () => {
            await connector.load$();
        });
    });

    it('returns null from getTlsInfo$() for plain HTTP requests', async () => {
        const connector = new JsConnect(`${baseUrl}/connect-test`);
        assert.equal(await connector.getTlsInfo$(), null);
    });

    it('captures TLS metadata on HTTPS even though response stream is destroyed', async () => {
        const { keyPem, certPem } = createEphemeralSelfSignedCert({
            commonName: 'localhost',
            dnsNames: ['localhost'],
            ipAddresses: ['127.0.0.1']
        });

        const httpsServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
            res.writeHead(204);
            res.end();
        });
        await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));

        try {
            const port = httpsServer.address().port;
            const connector = new JsConnect(`https://127.0.0.1:${port}/`, { ca: certPem });
            assert.equal(await connector.getResponseStatusCode$(), 204);

            const tlsInfo = await connector.getTlsInfo$();
            assert.ok(tlsInfo);
            assert.equal(tlsInfo.authorized, true);
            assert.ok(tlsInfo.protocol && tlsInfo.protocol.startsWith('TLSv'));
            assert.ok(tlsInfo.certificate);
            assert.equal(tlsInfo.certificate.subject.CN, 'localhost');
        } finally {
            await new Promise((resolve) => httpsServer.close(resolve));
        }
    });
});
