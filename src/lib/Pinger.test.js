import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Pinger from './Pinger.js';
import Storage from './Storage.js';
import SqliteQueueStore from './queue/SqliteQueueStore.js';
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
});
