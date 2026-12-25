import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import QueueStore from './QueueStore.js';

describe('QueueStore', () => {
    it('throws Not implemented for every abstract interface method', async () => {
        const store = new QueueStore();
        const methods = [
            () => store.init$(),
            () => store.enqueueJob$({ testName: 't', sourceUrl: 'https://example.com', items: [] }),
            () => store.resetStaleInProgress$(),
            () => store.completeOrphanedJobs$(),
            () => store.claimNextItem$(),
            () => store.completeItem$(1, { httpStatus: 200 }),
            () => store.failOrRetryItem$(1, { errorMessage: 'boom' }),
            () => store.tryCompleteJob$(1),
            () => store.pruneCompletedJobs$(1000),
            () => store.getJobProgress$(1),
            () => store.listJobsStatus$(5)
        ];

        for (const call of methods) {
            await assert.rejects(call, /Not implemented!/);
        }
    });
});
