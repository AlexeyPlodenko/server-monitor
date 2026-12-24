export default class QueueStore {
    /**
     * @returns {Promise<void>}
     */
    async init$() {
        throw new Error('Not implemented!');
    }

    /**
     * @param {{ testName: string, sourceUrl: string, items: Array<{ url: string, domain: string, validStatusCodes?: number|string|Array<number|string>, method?: string }>, maxAttempts?: number, delayBetweenRequestsMs?: number, maxFailures?: number|null, maxFailureStatusCodes?: number|string|Array<number|string>|null }} job
     * @returns {Promise<{ jobId: number|null, enqueued: number, skipped: boolean }>}
     */
    async enqueueJob$(job) {
        throw new Error('Not implemented!');
    }

    /**
     * @returns {Promise<number>}
     */
    async resetStaleInProgress$() {
        throw new Error('Not implemented!');
    }

    /**
     * Finalizes any active jobs that already have zero remaining items or have
     * reached their maxFailures threshold (e.g. after a crash right before tryCompleteJob$).
     *
     * @returns {Promise<Array<{ id: number, testName: string, sourceUrl: string, totalCount: number, passedCount: number, failedCount: number, skippedCount: number, stoppedEarly: boolean, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }>>}
     */
    async completeOrphanedJobs$() {
        throw new Error('Not implemented!');
    }

    /**
     * @param {string[]} [excludedDomains]
     * @returns {Promise<{ id: number, jobId: number, url: string, domain: string, validStatusCodes: Array<number|string>, method: string, attempts: number, maxAttempts: number, delayBetweenRequestsMs: number }|null>}
     */
    async claimNextItem$(excludedDomains = []) {
        throw new Error('Not implemented!');
    }

    /**
     * @param {number} itemId
     * @param {{ httpStatus: number }} result
     * @returns {Promise<void>}
     */
    async completeItem$(itemId, result) {
        throw new Error('Not implemented!');
    }

    /**
     * @param {number} itemId
     * @param {{ httpStatus?: number|null, errorMessage: string, retryDelayMs?: number }} result
     * @returns {Promise<{ finalStatus: 'pending'|'failed', attempts: number }|null>}
     */
    async failOrRetryItem$(itemId, result) {
        throw new Error('Not implemented!');
    }

    /**
     * @param {number} jobId
     * @returns {Promise<{ id: number, testName: string, sourceUrl: string, totalCount: number, passedCount: number, failedCount: number, skippedCount: number, stoppedEarly: boolean, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }|null>}
     */
    async tryCompleteJob$(jobId) {
        throw new Error('Not implemented!');
    }

    /**
     * @param {number} maxAgeMs
     * @returns {Promise<number>}
     */
    async pruneCompletedJobs$(maxAgeMs) {
        throw new Error('Not implemented!');
    }

    /**
     * @param {number} jobId
     * @returns {Promise<{ id: number, testName: string, status: string, totalCount: number, passedCount: number, failedCount: number, inProgressCount: number, pendingCount: number, skippedCount: number }|null>}
     */
    async getJobProgress$(jobId) {
        throw new Error('Not implemented!');
    }

    /**
     * @param {number} [limit=10]
     * @returns {Promise<Array<{ id: number, testName: string, sourceUrl: string, status: string, totalCount: number, delayBetweenRequestsMs: number, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, nextRunAt: number, createdAt: number, completedAt: number|null, passedCount: number, failedCount: number, inProgressCount: number, pendingCount: number, skippedCount: number, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }>>}
     */
    async listJobsStatus$(limit = 10) {
        throw new Error('Not implemented!');
    }
}
