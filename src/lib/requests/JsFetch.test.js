import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import JsFetch from './JsFetch.js';
import { createEphemeralSelfSignedCert } from '../../test-utils/ephemeralCert.js';

describe('JsFetch', () => {
    let server;
    let baseUrl;

    before(async () => {
        server = http.createServer((req, res) => {
            if (req.url === '/test') {
                res.writeHead(200, { 'content-type': 'text/plain' });
                res.end('Hello World');
            } else if (req.url === '/error') {
                res.writeHead(500, { 'content-type': 'text/plain' });
                res.end('Internal Server Error');
            } else if (req.url === '/echo') {
                const chunks = [];
                req.on('data', (chunk) => chunks.push(chunk));
                req.on('end', () => {
                    res.writeHead(200, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({
                        method: req.method,
                        headers: req.headers,
                        body: Buffer.concat(chunks).toString('utf8')
                    }));
                });
            } else if (req.url === '/utf8') {
                res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
                const buf = Buffer.from('Sveiki, \u20AC\uD83D\uDE80', 'utf8');
                // Split directly inside multi-byte UTF-8 sequence
                const splitPoint = buf.indexOf(0xe2) + 1;
                res.write(buf.subarray(0, splitPoint));
                setTimeout(() => {
                    res.end(buf.subarray(splitPoint));
                }, 5);
            } else if (req.url === '/r1') {
                res.writeHead(301, { Location: '/r2' });
                res.end();
            } else if (req.url === '/r2') {
                res.writeHead(302, { Location: '/test' });
                res.end();
            } else if (req.url === '/post-303') {
                res.writeHead(303, { Location: '/echo' });
                res.end();
            } else if (req.url === '/post-302') {
                res.writeHead(302, { Location: '/echo' });
                res.end();
            } else if (req.url === '/post-307') {
                res.writeHead(307, { Location: '/echo' });
                res.end();
            } else if (req.url === '/loop-a') {
                res.writeHead(302, { Location: '/loop-b' });
                res.end();
            } else if (req.url === '/loop-b') {
                res.writeHead(302, { Location: '/loop-a' });
                res.end();
            } else {
                res.writeHead(404);
                res.end('Not Found');
            }
        });

        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
    });

    after(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    it('loads URL and extracts status code, headers, and body text', async () => {
        const fetcher = new JsFetch(`${baseUrl}/test`);
        assert.equal(fetcher.getUrl(), `${baseUrl}/test`);

        const statusCode = await fetcher.getResponseStatusCode$();
        assert.equal(statusCode, 200);

        const text = await fetcher.getResponseText$();
        assert.equal(text, 'Hello World');

        const headers = await fetcher.getResponseHeaders$();
        assert.equal(headers['content-type'], 'text/plain');

        const mimeType = await fetcher.getResponseMimeType$();
        assert.equal(mimeType, 'text/plain');

        const loadTime = await fetcher.getLoadTimeMs$();
        assert.ok(typeof loadTime === 'number');
        assert.ok(loadTime >= 0);

        const timings = fetcher.getTimings();
        assert.ok(timings !== null);
        assert.ok(typeof timings.total === 'number');
    });

    it('handles 500 Internal Server Error without crashing', async () => {
        const fetcher = new JsFetch(`${baseUrl}/error`);
        assert.equal(await fetcher.getResponseStatusCode$(), 500);
        assert.equal(await fetcher.getResponseText$(), 'Internal Server Error');
    });

    it('rejects on network connection failure', async () => {
        const fetcher = new JsFetch('http://127.0.0.1:59999/failed');
        await assert.rejects(async () => {
            await fetcher.load$();
        });
    });

    it('drains and discards response body when discardBody is true', async () => {
        const fetcher = new JsFetch(`${baseUrl}/test`, { discardBody: true });

        const statusCode = await fetcher.getResponseStatusCode$();
        assert.equal(statusCode, 200);

        const text = await fetcher.getResponseText$();
        assert.equal(text, '');

        const headers = await fetcher.getResponseHeaders$();
        assert.equal(headers['content-type'], 'text/plain');

        const timings = fetcher.getTimings();
        assert.ok(typeof timings.total === 'number');
    });

    it('returns null from getTlsInfo$() for plain HTTP requests', async () => {
        const fetcher = new JsFetch(`${baseUrl}/test`);
        const tlsInfo = await fetcher.getTlsInfo$();
        assert.equal(tlsInfo, null);
    });

    it('captures TLS certificate metadata from HTTPS requests', async () => {
        const { keyPem, certPem } = createEphemeralSelfSignedCert({
            commonName: 'localhost',
            dnsNames: ['localhost'],
            ipAddresses: ['127.0.0.1']
        });

        const httpsServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('Secure OK');
        });
        await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));

        try {
            const port = httpsServer.address().port;
            const fetcher = new JsFetch(`https://127.0.0.1:${port}/`, { ca: certPem });
            const tlsInfo = await fetcher.getTlsInfo$();

            assert.ok(tlsInfo);
            assert.equal(tlsInfo.authorized, true);
            assert.equal(tlsInfo.authorizationError, null);
            assert.ok(tlsInfo.protocol && tlsInfo.protocol.startsWith('TLSv'));
            assert.ok(tlsInfo.certificate);
            assert.equal(tlsInfo.certificate.subject.CN, 'localhost');
            assert.equal(await fetcher.getResponseText$(), 'Secure OK');
        } finally {
            await new Promise((resolve) => httpsServer.close(resolve));
        }
    });

    it('sends JSON, string, Buffer, and URLSearchParams request bodies and preserves explicit Content-Type', async () => {
        const jsonFetcher = new JsFetch(`${baseUrl}/echo`, {
            method: 'POST',
            json: { ping: true }
        });
        const jsonEcho = JSON.parse(await jsonFetcher.getResponseText$());
        assert.equal(jsonEcho.method, 'POST');
        assert.equal(jsonEcho.headers['content-type'], 'application/json');
        assert.equal(jsonEcho.headers['content-length'], String(Buffer.byteLength('{"ping":true}')));
        assert.equal(jsonEcho.body, '{"ping":true}');

        const customCtFetcher = new JsFetch(`${baseUrl}/echo`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/vnd.api+json' },
            json: { ok: 1 }
        });
        const customCtEcho = JSON.parse(await customCtFetcher.getResponseText$());
        assert.equal(customCtEcho.method, 'PUT');
        assert.equal(customCtEcho.headers['content-type'], 'application/vnd.api+json');

        const formFetcher = new JsFetch(`${baseUrl}/echo`, {
            method: 'POST',
            body: new URLSearchParams({ a: '1', b: 'two' })
        });
        const formEcho = JSON.parse(await formFetcher.getResponseText$());
        assert.equal(formEcho.headers['content-type'], 'application/x-www-form-urlencoded');
        assert.equal(formEcho.body, 'a=1&b=two');

        const strFetcher = new JsFetch(`${baseUrl}/echo`, {
            method: 'POST',
            body: 'raw-text'
        });
        assert.equal(JSON.parse(await strFetcher.getResponseText$()).body, 'raw-text');

        const bufFetcher = new JsFetch(`${baseUrl}/echo`, {
            method: 'POST',
            body: Buffer.from('raw-buf', 'utf8')
        });
        assert.equal(JSON.parse(await bufFetcher.getResponseText$()).body, 'raw-buf');

        assert.throws(() => new JsFetch(`${baseUrl}/echo`, { body: 'a', json: { a: 1 } }), /both "body" and "json"/);

        const badBody = new JsFetch(`${baseUrl}/echo`, { body: 12345 });
        await assert.rejects(async () => { await badBody.load$(); }, /must be a string/);
    });

    it('preserves multi-byte UTF-8 across chunk boundaries and tracks response byte length', async () => {
        const expected = 'Sveiki, \u20AC\uD83D\uDE80';
        const fetcher = new JsFetch(`${baseUrl}/utf8`);
        assert.equal(await fetcher.getResponseText$(), expected);
        assert.equal(await fetcher.getResponseByteLength$(), Buffer.byteLength(expected, 'utf8'));

        const discarded = new JsFetch(`${baseUrl}/utf8`, { discardBody: true });
        assert.equal(await discarded.getResponseText$(), '');
        assert.equal(await discarded.getResponseByteLength$(), Buffer.byteLength(expected, 'utf8'));
    });

    it('does not follow redirects by default', async () => {
        const fetcher = new JsFetch(`${baseUrl}/r1`);
        assert.equal(await fetcher.getResponseStatusCode$(), 301);
        assert.equal(await fetcher.getFinalUrl$(), `${baseUrl}/r1`);
        assert.deepEqual(await fetcher.getRedirectChain$(), []);
    });

    it('follows multi-hop redirects and tracks redirect chain and final URL', async () => {
        const fetcher = new JsFetch(`${baseUrl}/r1`, { followRedirects: true });
        assert.equal(await fetcher.getResponseStatusCode$(), 200);
        assert.equal(await fetcher.getResponseText$(), 'Hello World');
        assert.equal(await fetcher.getFinalUrl$(), `${baseUrl}/test`);
        assert.deepEqual(await fetcher.getRedirectChain$(), [
            { url: `${baseUrl}/r1`, statusCode: 301, location: `${baseUrl}/r2` },
            { url: `${baseUrl}/r2`, statusCode: 302, location: `${baseUrl}/test` }
        ]);
    });

    it('handles POST redirect semantics (303/302 -> GET without body, 307 preserves POST + body)', async () => {
        for (const path of ['/post-303', '/post-302']) {
            const fetcher = new JsFetch(`${baseUrl}${path}`, {
                method: 'POST',
                json: { hello: 'world' },
                followRedirects: true
            });
            const echo = JSON.parse(await fetcher.getResponseText$());
            assert.equal(echo.method, 'GET');
            assert.equal(echo.body, '');
            assert.equal(echo.headers['content-type'], undefined);
            assert.equal(echo.headers['content-length'], undefined);
        }

        const preserved = new JsFetch(`${baseUrl}/post-307`, {
            method: 'POST',
            json: { hello: 'world' },
            followRedirects: true
        });
        const echo307 = JSON.parse(await preserved.getResponseText$());
        assert.equal(echo307.method, 'POST');
        assert.equal(echo307.body, '{"hello":"world"}');
        assert.equal(echo307.headers['content-type'], 'application/json');
    });

    it('detects redirect loops and enforces maxRedirects', async () => {
        const loop = new JsFetch(`${baseUrl}/loop-a`, { followRedirects: true });
        await assert.rejects(async () => { await loop.load$(); }, /Redirect loop detected/);

        const limited = new JsFetch(`${baseUrl}/r1`, { followRedirects: true, maxRedirects: 1 });
        await assert.rejects(async () => { await limited.load$(); }, /Exceeded maximum redirects/);

        assert.throws(() => new JsFetch(`${baseUrl}/r1`, { followRedirects: true, maxRedirects: -1 }), /maxRedirects/);
    });

    it('strips Authorization and Cookie headers on cross-origin redirects', async () => {
        const targetServer = http.createServer((req, res) => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ headers: req.headers }));
        });
        await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve));

        const targetPort = targetServer.address().port;
        const targetUrl = `http://127.0.0.1:${targetPort}/landing`;
        const redirectServer = http.createServer((req, res) => {
            res.writeHead(302, { Location: targetUrl });
            res.end();
        });
        await new Promise((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));

        try {
            const redirectPort = redirectServer.address().port;
            const fetcher = new JsFetch(`http://127.0.0.1:${redirectPort}/start`, {
                followRedirects: true,
                headers: {
                    Authorization: 'Bearer test-token-value',
                    Cookie: 'session=abc',
                    'X-Trace-Id': 'keep-me'
                }
            });
            const data = JSON.parse(await fetcher.getResponseText$());
            assert.equal(data.headers.authorization, undefined);
            assert.equal(data.headers.cookie, undefined);
            assert.equal(data.headers['x-trace-id'], 'keep-me');
        } finally {
            await new Promise((resolve) => redirectServer.close(resolve));
            await new Promise((resolve) => targetServer.close(resolve));
        }
    });

    it('closes unread response streams immediately, is idempotent, and rejects later body reads', async () => {
        let serverClosed = false;
        let interval = null;
        const streamServer = http.createServer((req, res) => {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.write('chunk-0\n');
            interval = setInterval(() => {
                if (!res.destroyed) {
                    res.write('chunk\n');
                }
            }, 25);
            res.on('close', () => {
                serverClosed = true;
                if (interval) {
                    clearInterval(interval);
                    interval = null;
                }
            });
        });
        await new Promise((resolve) => streamServer.listen(0, '127.0.0.1', resolve));

        try {
            const port = streamServer.address().port;
            const fetcher = new JsFetch(`http://127.0.0.1:${port}/stream`);
            assert.equal(await fetcher.getResponseStatusCode$(), 200);

            fetcher.close();
            fetcher.close();

            await new Promise((resolve) => setTimeout(resolve, 100));
            assert.equal(serverClosed, true);

            await assert.rejects(async () => {
                await fetcher.getResponseText$();
            }, /after JsFetch was closed/);
        } finally {
            if (interval) clearInterval(interval);
            await new Promise((resolve) => streamServer.close(resolve));
        }
    });

    it('treats close() as a safe no-op before load$() and after body consumption', async () => {
        const unopened = new JsFetch(`${baseUrl}/test`);
        unopened.close();
        unopened.close();
        await assert.rejects(async () => {
            await unopened.load$();
        }, /after JsFetch was closed/);

        const consumed = new JsFetch(`${baseUrl}/test`);
        assert.equal(await consumed.getResponseText$(), 'Hello World');
        assert.doesNotThrow(() => consumed.close());
        assert.doesNotThrow(() => consumed.close());
    });

    it('enforces maxResponseBytes on buffered bodies and validates option values', async () => {
        const payload = 'x'.repeat(2048);
        const bigServer = http.createServer((req, res) => {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.write(payload.slice(0, 1024));
            setTimeout(() => {
                if (!res.destroyed) {
                    res.end(payload.slice(1024));
                }
            }, 5);
        });
        await new Promise((resolve) => bigServer.listen(0, '127.0.0.1', resolve));

        try {
            const port = bigServer.address().port;
            const url = `http://127.0.0.1:${port}/big`;

            const capped = new JsFetch(url, { maxResponseBytes: 1024 });
            await assert.rejects(async () => {
                await capped.getResponseText$();
            }, /exceeded maximum allowed size of 1024 bytes/);

            const exact = new JsFetch(url, { maxResponseBytes: 2048 });
            assert.equal(await exact.getResponseText$(), payload);

            const uncapped = new JsFetch(url, { maxResponseBytes: null });
            assert.equal(await uncapped.getResponseText$(), payload);

            for (const bad of [0, -1, 1.5, '10']) {
                assert.throws(() => new JsFetch(url, { maxResponseBytes: bad }), /maxResponseBytes/);
            }
        } finally {
            await new Promise((resolve) => bigServer.close(resolve));
        }
    });

    it('enforces hard total request deadline on trickle responses and slow redirect chains', async () => {
        const timers = new Set();
        const trickleServer = http.createServer((req, res) => {
            if (req.url === '/trickle') {
                res.writeHead(200, { 'content-type': 'text/plain' });
                let count = 0;
                res.write(`c${count}\n`);
                const timer = setInterval(() => {
                    count++;
                    if (res.destroyed || count >= 12) {
                        clearInterval(timer);
                        timers.delete(timer);
                        if (!res.destroyed) res.end('done');
                        return;
                    }
                    res.write(`c${count}\n`);
                }, 40);
                timers.add(timer);
                res.on('close', () => {
                    clearInterval(timer);
                    timers.delete(timer);
                });
            } else if (req.url === '/slow-r1') {
                const timer = setTimeout(() => {
                    timers.delete(timer);
                    if (!res.destroyed) {
                        res.writeHead(302, { Location: '/slow-r2' });
                        res.end();
                    }
                }, 90);
                timers.add(timer);
            } else if (req.url === '/slow-r2') {
                const timer = setTimeout(() => {
                    timers.delete(timer);
                    if (!res.destroyed) {
                        res.writeHead(200, { 'content-type': 'text/plain' });
                        res.end('ok');
                    }
                }, 90);
                timers.add(timer);
            }
        });
        await new Promise((resolve) => trickleServer.listen(0, '127.0.0.1', resolve));

        try {
            const port = trickleServer.address().port;

            const trickleBuffered = new JsFetch(`http://127.0.0.1:${port}/trickle`, { timeout: 150 });
            await assert.rejects(async () => {
                await trickleBuffered.getResponseText$();
            }, /timed out/);

            const trickleDiscarded = new JsFetch(`http://127.0.0.1:${port}/trickle`, { timeout: 150, discardBody: true });
            await assert.rejects(async () => {
                await trickleDiscarded.load$();
            }, /timed out/);

            const slowRedirects = new JsFetch(`http://127.0.0.1:${port}/slow-r1`, {
                followRedirects: true,
                timeout: 140
            });
            await assert.rejects(async () => {
                await slowRedirects.getResponseText$();
            }, /timed out/);

            const disabledTotal = new JsFetch(`http://127.0.0.1:${port}/trickle`, {
                timeout: 120,
                totalTimeout: null
            });
            const text = await disabledTotal.getResponseText$();
            assert.ok(text.endsWith('done'));

            for (const bad of [0, -1, 1.5, '100']) {
                assert.throws(() => new JsFetch(`${baseUrl}/test`, { totalTimeout: bad }), /totalTimeout/);
            }
        } finally {
            for (const timer of timers) {
                clearTimeout(timer);
                clearInterval(timer);
            }
            timers.clear();
            await new Promise((resolve) => trickleServer.close(resolve));
        }
    });

    it('reports Request timed out when inactivity timeout fires after headers arrive', async () => {
        const stallServer = http.createServer((req, res) => {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.write('partial');
            // Intentionally keep the response open without sending further bytes
        });
        await new Promise((resolve) => stallServer.listen(0, '127.0.0.1', resolve));

        try {
            const port = stallServer.address().port;
            const url = `http://127.0.0.1:${port}/stall`;

            // Timeout during body read with totalTimeout disabled
            const duringRead = new JsFetch(url, { timeout: 100, totalTimeout: null });
            assert.equal(await duringRead.getResponseStatusCode$(), 200);
            await assert.rejects(async () => {
                await duringRead.getResponseText$();
            }, /Request timed out/);

            // Timeout before text() is called with totalTimeout disabled
            const beforeRead = new JsFetch(url, { timeout: 80, totalTimeout: null });
            assert.equal(await beforeRead.getResponseStatusCode$(), 200);
            await new Promise((resolve) => setTimeout(resolve, 140));
            await assert.rejects(async () => {
                await beforeRead.getResponseText$();
            }, /Request timed out/);
        } finally {
            await new Promise((resolve) => stallServer.close(resolve));
        }
    });
});
