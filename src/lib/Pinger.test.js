import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Pinger from './Pinger.js';
import Storage from './Storage.js';
import SqliteQueueStore from './queue/SqliteQueueStore.js';
import IsStatusCode from './validators/IsStatusCode.js';
import HasUnchangedContent from './validators/HasUnchangedContent.js';
import { config } from './config.js';

describe('Pinger', () => {
    describe('formatErrorMessage', () => {
        it('formats error message with test name, url, error message, and code', () => {
            const test = {
                name: 'example.com connects',
                url: 'https://example.com/catalogue'
            };
            const err = new Error('connect ECONNREFUSED 203.0.113.10:443');
            err.code = 'ECONNREFUSED';

            const formatted = Pinger.formatErrorMessage(test, err);
            assert.equal(
                formatted,
                'Test "example.com connects" failed for the URL "https://example.com/catalogue". connect ECONNREFUSED 203.0.113.10:443 (code: ECONNREFUSED)'
            );
        });

        it('formats error message without code when err.code does not exist', () => {
            const test = {
                name: 'Timeout Check',
                url: 'https://example.com/api'
            };
            const err = new Error('Request timed out');

            const formatted = Pinger.formatErrorMessage(test, err);
            assert.equal(
                formatted,
                'Test "Timeout Check" failed for the URL "https://example.com/api". Request timed out'
            );
        });

        it('handles error with empty message', () => {
            const test = {
                name: 'Empty Error Check',
                url: 'https://example.com'
            };
            const err = new Error('');

            const formatted = Pinger.formatErrorMessage(test, err);
            assert.equal(
                formatted,
                'Test "Empty Error Check" failed for the URL "https://example.com". Unknown error'
            );
        });
    });

    describe('extractDomain', () => {
        it('extracts hostnames from HTTP, HTTPS, TLS, and DNS URLs', () => {
            assert.equal(Pinger.extractDomain('https://example.com/path'), 'example.com');
            assert.equal(Pinger.extractDomain('http://sub.example.com:8080/a'), 'sub.example.com');
            assert.equal(Pinger.extractDomain('tls://mail.example.com:465'), 'mail.example.com');
            assert.equal(Pinger.extractDomain('dns://example.com'), 'example.com');
        });

        it('handles bare hostnames and IPv4/IPv6 addresses', () => {
            assert.equal(Pinger.extractDomain('example.com'), 'example.com');
            assert.equal(Pinger.extractDomain('example.com:443'), 'example.com');
            assert.equal(Pinger.extractDomain('203.0.113.10'), '203.0.113.10');
            assert.equal(Pinger.extractDomain('2001:db8::1'), '2001:db8::1');
        });
    });

    describe('queue integration', () => {
        it('cleans up cleanly when constructed without a queueStore', async () => {
            const storage = new Storage(':memory:');
            await storage.init$();

            const pinger = new Pinger(storage);
            pinger.setTests([]);
            await pinger.cleanup();
        });

        it('makes concurrent and repeated cleanup() calls idempotent', async () => {
            const storage = new Storage(':memory:');
            await storage.init$();

            const pinger = new Pinger(storage);
            pinger.setTests([]);
            await assert.doesNotReject(async () => {
                await Promise.all([pinger.cleanup(), pinger.cleanup()]);
                await pinger.cleanup();
            });
        });

        it('routes failed queued job summary to the matching test Slack webhook', async () => {
            const receivedSlackPayloads = [];
            const prevSendSlack = config.sendSlackMessages;
            const prevDelay = config.sameDomainDelayMs;

            const server = http.createServer((req, res) => {
                if (req.url === '/slack' && req.method === 'POST') {
                    let body = '';
                    req.on('data', chunk => { body += chunk; });
                    req.on('end', () => {
                        receivedSlackPayloads.push(JSON.parse(body));
                        res.writeHead(200, { 'content-type': 'text/plain' });
                        res.end('ok');
                    });
                } else {
                    res.writeHead(404);
                    res.end('Not Found');
                }
            });

            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            const { port } = server.address();
            const baseUrl = `http://127.0.0.1:${port}`;
            const hostname = new URL(baseUrl).hostname;

            const storage = new Storage(':memory:');
            await storage.init$();
            const queueStore = new SqliteQueueStore(storage.getDb());
            await queueStore.init$();

            try {
                config.sendSlackMessages = true;
                config.sameDomainDelayMs = 0;

                await queueStore.enqueueJob$({
                    testName: 'queued-sitemap',
                    sourceUrl: `${baseUrl}/sitemap.xml`,
                    items: [{ url: `${baseUrl}/missing`, domain: hostname }],
                    maxAttempts: 1
                });

                const pinger = new Pinger(storage, queueStore);
                pinger.setTests([
                    {
                        name: 'queued-sitemap',
                        url: `${baseUrl}/sitemap.xml`,
                        runEveryMs: 86400000,
                        lastCheckTime: Date.now(),
                        slackWebhookUrl: `${baseUrl}/slack`
                    }
                ]);

                pinger.start();
                const deadline = Date.now() + 5000;
                while (Date.now() < deadline) {
                    const progress = await queueStore.getJobProgress$(1);
                    if (progress && progress.status === 'done') break;
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                await pinger.cleanup();

                assert.equal(receivedSlackPayloads.length, 1);
                assert.match(receivedSlackPayloads[0].text, /Test "queued-sitemap" failed/);
                assert.match(receivedSlackPayloads[0].text, /\/missing \(Expected HTTP 200, got 404\)/);
            } finally {
                config.sendSlackMessages = prevSendSlack;
                config.sameDomainDelayMs = prevDelay;
                await new Promise(resolve => server.close(resolve));
            }
        });
    });

    describe('state persistence', () => {
        it('saves and restores lastCheckTime when unchanged, resets when config changes, and restores sentMessages', async () => {
            const storage = new Storage(':memory:');
            await storage.init$();

            try {
                const savedTime = Date.now() - 5000;
                const sentEntry = ['slack:https://example.com/hook:dup', savedTime];
                const testA = {
                    name: 'stable-test',
                    url: 'https://example.com',
                    runEveryMs: 60000
                };
                const testB = {
                    name: 'changed-test',
                    url: 'https://example.com/v1',
                    runEveryMs: 60000
                };

                const writer = new Pinger(storage);
                writer.setTests([testA, testB]);
                await writer.loadState$();
                testA.lastCheckTime = savedTime;
                testB.lastCheckTime = savedTime;
                await writer.saveState$();
                await storage.saveAppState$('sentMessages', [sentEntry]);

                const loadedA = {
                    name: 'stable-test',
                    url: 'https://example.com',
                    runEveryMs: 60000
                };
                const loadedB = {
                    name: 'changed-test',
                    url: 'https://example.com/v2', // URL changed -> hash changes
                    runEveryMs: 60000
                };

                const beforeLoad = Date.now();
                const reader = new Pinger(storage);
                reader.setTests([loadedA, loadedB]);
                await reader.loadState$();

                assert.equal(loadedA.lastCheckTime, savedTime);
                assert.equal(typeof loadedB.lastCheckTime, 'number');
                assert.notEqual(loadedB.lastCheckTime, savedTime);
                assert.ok(loadedB.lastCheckTime >= beforeLoad - loadedB.runEveryMs);
                assert.ok(loadedB.lastCheckTime <= Date.now());

                // Clear DB key and re-save from reader to prove sentMessages was restored into memory
                await storage.saveAppState$('sentMessages', []);
                await reader.saveState$();
                assert.deepEqual(await storage.getAppState$('sentMessages'), [sentEntry]);
            } finally {
                await storage.close$();
            }
        });
    });

    describe('execution loop', () => {
        it('runs passing test silently, alerts on ValidationFailed and runtime errors, and injects storage into HasUnchangedContent', async () => {
            const receivedSlackPayloads = [];
            let dynamicBody = 'v1-content';

            const prevSendSlack = config.sendSlackMessages;
            const prevCooldown = config.cooldownMs;
            const prevDelay = config.sameDomainDelayMs;
            const prevDedup = config.deduplicationTimeoutMs;

            const server = http.createServer((req, res) => {
                if (req.url === '/slack' && req.method === 'POST') {
                    let body = '';
                    req.on('data', chunk => { body += chunk; });
                    req.on('end', () => {
                        receivedSlackPayloads.push(JSON.parse(body));
                        res.writeHead(200, { 'content-type': 'text/plain' });
                        res.end('ok');
                    });
                } else {
                    res.writeHead(404);
                    res.end('missing');
                }
            });

            let storage = null;
            let pinger = null;
            let cleanedUp = false;

            class DynamicOkRequest {
                async getResponseStatusCode$() { return 200; }
                async getResponseText$() { return dynamicBody; }
            }

            class ErrorRequest {
                async getResponseStatusCode$() {
                    const err = new Error('connect ECONNREFUSED');
                    err.code = 'ECONNREFUSED';
                    throw err;
                }
            }

            class OkRequest {
                async getResponseStatusCode$() { return 200; }
            }

            class FailRequest {
                async getResponseStatusCode$() { return 500; }
            }

            try {
                await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
                const { port } = server.address();
                const baseUrl = `http://127.0.0.1:${port}`;
                const slackWebhookUrl = `${baseUrl}/slack`;

                storage = new Storage(':memory:');
                await storage.init$();

                config.sendSlackMessages = true;
                config.cooldownMs = 0;
                config.sameDomainDelayMs = 0;
                config.deduplicationTimeoutMs = 60000;

                const hashValidator = new HasUnchangedContent({ stateKey: 'dyn_hash' });
                pinger = new Pinger(storage);
                const tests = [
                    {
                        name: 'passing-check',
                        url: `${baseUrl}/ok`,
                        runEveryMs: 100000,
                        request: OkRequest,
                        validators: [new IsStatusCode(200)],
                        slackWebhookUrl
                    },
                    {
                        name: 'validation-fail-check',
                        url: `${baseUrl}/fail`,
                        runEveryMs: 100000,
                        request: FailRequest,
                        validators: [new IsStatusCode(200)],
                        slackWebhookUrl
                    },
                    {
                        name: 'runtime-error-check',
                        url: `${baseUrl}/down`,
                        runEveryMs: 100000,
                        request: ErrorRequest,
                        validators: [new IsStatusCode(200)],
                        slackWebhookUrl
                    },
                    {
                        name: 'content-hash-check',
                        url: `${baseUrl}/dynamic`,
                        runEveryMs: 100000,
                        request: DynamicOkRequest,
                        validators: [hashValidator],
                        slackWebhookUrl
                    }
                ];

                pinger.setTests(tests);
                pinger.start();

                const waitDeadline = Date.now() + 2000;
                while (Date.now() < waitDeadline) {
                    if (tests.every(t => t.lastCheckTime)) break;
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                assert.equal(tests.every(t => Boolean(t.lastCheckTime)), true, 'all 4 tests should have executed once');

                dynamicBody = 'v2-defaced';
                const prevRun = Date.now() - 200000;
                tests[3].lastCheckTime = prevRun;
                const rerunDeadline = Date.now() + 2000;
                while (Date.now() < rerunDeadline) {
                    if (tests[3].lastCheckTime > prevRun) break;
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                assert.ok(tests[3].lastCheckTime > prevRun, 'content-hash-check should have re-run after baseline change');

                await pinger.cleanup();
                cleanedUp = true;

                assert.ok(receivedSlackPayloads.length >= 1);
                const combinedText = receivedSlackPayloads.map(p => p.text).join('\n');
                assert.ok(!combinedText.includes('passing-check'));
                assert.match(combinedText, /validation-fail-check.*Invalid HTTP response status code/s);
                assert.match(combinedText, /runtime-error-check.*ECONNREFUSED/s);
                assert.match(combinedText, /content-hash-check.*Content changed/s);
            } finally {
                if (pinger && !cleanedUp) {
                    await pinger.cleanup();
                } else if (storage && !cleanedUp) {
                    await storage.close$();
                }
                config.sendSlackMessages = prevSendSlack;
                config.cooldownMs = prevCooldown;
                config.sameDomainDelayMs = prevDelay;
                config.deduplicationTimeoutMs = prevDedup;
                if (server.listening) {
                    await new Promise(resolve => server.close(resolve));
                }
            }
        });
    });
});
