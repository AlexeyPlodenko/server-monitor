import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ResponseTest from './ResponseTest.js';
import ValidationFailed from './errors/ValidationFailed.js';

describe('ResponseTest', () => {
    it('executes validators successfully when all pass', async () => {
        class MockRequest {
            constructor(url) {
                this.url = url;
            }
        }

        const mockValidator = {
            setRequest: () => {},
            isValid$: async () => true,
            errorMessage$: async () => ''
        };

        const responseTest = new ResponseTest({
            name: 'Test 1',
            url: 'https://example.com',
            request: MockRequest,
            validators: [mockValidator]
        });

        await assert.doesNotReject(async () => {
            await responseTest.execute$();
        });
    });

    it('throws ValidationFailed when any validator fails', async () => {
        class MockRequest {
            constructor(url) {
                this.url = url;
            }
        }

        const mockValidator = {
            setRequest: () => {},
            isValid$: async () => false,
            errorMessage$: async () => 'Status code was 500'
        };

        const responseTest = new ResponseTest({
            name: 'Failing Test',
            url: 'https://example.com',
            request: MockRequest,
            validators: [mockValidator]
        });

        await assert.rejects(
            async () => {
                await responseTest.execute$();
            },
            (err) => {
                assert.ok(err instanceof ValidationFailed);
                assert.equal(err.message, 'Test "Failing Test" failed for the URL "https://example.com". Status code was 500');
                return true;
            }
        );
    });

    it('passes ip and options to request constructor', async () => {
        let capturedUrl = null;
        let capturedOptions = null;

        class MockRequest {
            constructor(url, options) {
                capturedUrl = url;
                capturedOptions = options;
            }
        }

        const mockValidator = {
            setRequest: () => {},
            isValid$: async () => true,
            errorMessage$: async () => ''
        };

        const responseTest = new ResponseTest({
            name: 'IP Test',
            url: 'https://example.com',
            ip: '1.2.3.4',
            options: { timeout: 5000 },
            request: MockRequest,
            validators: [mockValidator]
        });

        await responseTest.execute$();

        assert.equal(capturedUrl, 'https://example.com');
        assert.deepEqual(capturedOptions, { ip: '1.2.3.4', timeout: 5000 });
    });

    it('injects testName, testUrl, and queueStore when supported by validator', async () => {
        const calls = {};

        class MockRequest {
            constructor(url) {
                this.url = url;
            }
        }

        const fakeQueueStore = { id: 'queue' };
        const mockValidator = {
            setRequest: (req) => { calls.req = req; },
            setTestName: (name) => { calls.name = name; },
            setTestUrl: (url) => { calls.url = url; },
            setQueueStore: (store) => { calls.store = store; },
            isValid$: async () => true,
            errorMessage$: async () => ''
        };

        const responseTest = new ResponseTest({
            name: 'Queue Test',
            url: 'https://example.com/sitemap.xml',
            request: MockRequest,
            validators: [mockValidator]
        }, { queueStore: fakeQueueStore });

        await responseTest.execute$();

        assert.equal(calls.name, 'Queue Test');
        assert.equal(calls.url, 'https://example.com/sitemap.xml');
        assert.equal(calls.store, fakeQueueStore);
    });

    it('does not call setQueueStore when context omits queueStore', async () => {
        let queueStoreCalled = false;

        class MockRequest {}

        const mockValidator = {
            setRequest: () => {},
            setQueueStore: () => { queueStoreCalled = true; },
            isValid$: async () => true,
            errorMessage$: async () => ''
        };

        const responseTest = new ResponseTest({
            name: 'Default Test',
            url: 'https://example.com',
            request: MockRequest,
            validators: [mockValidator]
        });

        await responseTest.execute$();
        assert.equal(queueStoreCalled, false);
    });

    it('injects storage when context provides it and skips when omitted', async () => {
        let capturedStorage = null;
        let storageCalled = false;

        class MockRequest {}

        const mockValidator = {
            setRequest: () => {},
            setStorage: (s) => {
                storageCalled = true;
                capturedStorage = s;
            },
            isValid$: async () => true,
            errorMessage$: async () => ''
        };

        await new ResponseTest({
            name: 'No Storage Test',
            url: 'https://example.com',
            request: MockRequest,
            validators: [mockValidator]
        }).execute$();
        assert.equal(storageCalled, false);

        const fakeStorage = { id: 'sqlite' };
        await new ResponseTest({
            name: 'With Storage Test',
            url: 'https://example.com',
            request: MockRequest,
            validators: [mockValidator]
        }, { storage: fakeStorage }).execute$();
        assert.equal(storageCalled, true);
        assert.equal(capturedStorage, fakeStorage);
    });

    it('returns deferred true when any validator reports isDeferred() === true', async () => {
        class MockRequest {}

        const normalValidator = {
            setRequest: () => {},
            isValid$: async () => true,
            errorMessage$: async () => ''
        };
        const deferredValidator = {
            setRequest: () => {},
            isValid$: async () => true,
            isDeferred: () => true,
            errorMessage$: async () => ''
        };

        const normalResult = await new ResponseTest({
            name: 'Normal Test',
            url: 'https://example.com',
            request: MockRequest,
            validators: [normalValidator]
        }).execute$();
        assert.deepEqual(normalResult, { deferred: false });

        const deferredResult = await new ResponseTest({
            name: 'Deferred Test',
            url: 'https://example.com/sitemap.xml',
            request: MockRequest,
            validators: [normalValidator, deferredValidator]
        }).execute$();
        assert.deepEqual(deferredResult, { deferred: true });
    });

    it('calls request.close() after passing, failing, and unexpected validator errors', async () => {
        let closeCalls = 0;

        class CloseableRequest {
            close() {
                closeCalls++;
            }
        }

        const passingValidator = {
            setRequest: () => {},
            isValid$: async () => true,
            errorMessage$: async () => ''
        };
        const failingValidator = {
            setRequest: () => {},
            isValid$: async () => false,
            errorMessage$: async () => 'nope'
        };
        const throwingValidator = {
            setRequest: () => {},
            isValid$: async () => {
                throw new Error('boom');
            },
            errorMessage$: async () => ''
        };

        await new ResponseTest({
            name: 'Pass Close',
            url: 'https://example.com',
            request: CloseableRequest,
            validators: [passingValidator]
        }).execute$();
        assert.equal(closeCalls, 1);

        await assert.rejects(
            () => new ResponseTest({
                name: 'Fail Close',
                url: 'https://example.com',
                request: CloseableRequest,
                validators: [failingValidator]
            }).execute$(),
            ValidationFailed
        );
        assert.equal(closeCalls, 2);

        await assert.rejects(
            () => new ResponseTest({
                name: 'Throw Close',
                url: 'https://example.com',
                request: CloseableRequest,
                validators: [throwingValidator]
            }).execute$(),
            /boom/
        );
        assert.equal(closeCalls, 3);
    });
});
