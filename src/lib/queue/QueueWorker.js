import chalk from "chalk";
import JsFetch from "../requests/JsFetch.js";
import { config } from "../config.js";
import { error, info } from "../helpers.js";
import { matchesStatusCode } from "./statusCodePattern.js";

const DEFAULT_TICK_INTERVAL_MS = 1000;
const DEFAULT_RETRY_DELAY_MS = 5000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_MAX_FAILURES_IN_MESSAGE = 10;
const DEFAULT_PROGRESS_LOG_EVERY = 25;
const DEFAULT_PRUNE_INTERVAL_MS = 3600000;
const DEFAULT_JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export default class QueueWorker {
    #queueStore;
    #lastRunByDomain;
    #onJobPassed;
    #onJobFailed;
    #requestClass;
    #getSameDomainDelayMs;
    #tickIntervalMs;
    #retryDelayMs;
    #requestTimeoutMs;
    #maxFailuresInMessage;
    #progressLogEvery;
    #pruneIntervalMs;
    #jobRetentionMs;

    #activeDomains = new Set();
    #tickInterval = null;
    #pruneInterval = null;
    #isTicking = false;
    #startPromise = null;
    #activeTickPromise = null;
    #stopped = false;

    /**
     * @param {Object} options
     * @param {import('./QueueStore.js').default} options.queueStore
     * @param {Map<string, number>} [options.lastRunByDomain]
     * @param {(summary: Object) => void} [options.onJobPassed]
     * @param {(summary: Object, formattedMessage: string) => void} [options.onJobFailed]
     * @param {typeof JsFetch} [options.requestClass]
     * @param {() => number} [options.getSameDomainDelayMs]
     * @param {number} [options.tickIntervalMs]
     * @param {number} [options.retryDelayMs]
     * @param {number} [options.requestTimeoutMs]
     * @param {number} [options.maxFailuresInMessage]
     * @param {number} [options.progressLogEvery]
     * @param {number} [options.pruneIntervalMs]
     * @param {number} [options.jobRetentionMs]
     */
    constructor({
        queueStore,
        lastRunByDomain = new Map(),
        onJobPassed = null,
        onJobFailed = null,
        requestClass = JsFetch,
        getSameDomainDelayMs = () => (config.sameDomainDelayMs !== undefined ? config.sameDomainDelayMs : 1000),
        tickIntervalMs = DEFAULT_TICK_INTERVAL_MS,
        retryDelayMs = DEFAULT_RETRY_DELAY_MS,
        requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
        maxFailuresInMessage = DEFAULT_MAX_FAILURES_IN_MESSAGE,
        progressLogEvery = DEFAULT_PROGRESS_LOG_EVERY,
        pruneIntervalMs = DEFAULT_PRUNE_INTERVAL_MS,
        jobRetentionMs = DEFAULT_JOB_RETENTION_MS
    }) {
        if (!queueStore) {
            throw new Error('QueueStore instance is required');
        }

        this.#queueStore = queueStore;
        this.#lastRunByDomain = lastRunByDomain;
        this.#onJobPassed = onJobPassed;
        this.#onJobFailed = onJobFailed;
        this.#requestClass = requestClass;
        this.#getSameDomainDelayMs = getSameDomainDelayMs;
        this.#tickIntervalMs = tickIntervalMs;
        this.#retryDelayMs = retryDelayMs;
        this.#requestTimeoutMs = requestTimeoutMs;
        this.#maxFailuresInMessage = maxFailuresInMessage;
        this.#progressLogEvery = progressLogEvery;
        this.#pruneIntervalMs = pruneIntervalMs;
        this.#jobRetentionMs = jobRetentionMs;
    }

    /**
     * @returns {Promise<void>}
     */
    async start$() {
        if (this.#startPromise) {
            return this.#startPromise;
        }
        if (this.#tickInterval) {
            clearInterval(this.#tickInterval);
            this.#tickInterval = null;
        }
        if (this.#pruneInterval) {
            clearInterval(this.#pruneInterval);
            this.#pruneInterval = null;
        }

        this.#stopped = false;
        const startPromise = this.#runStart$();
        this.#startPromise = startPromise;
        try {
            await startPromise;
        } finally {
            if (this.#startPromise === startPromise) {
                this.#startPromise = null;
            }
        }
    }

    /**
     * @returns {Promise<void>}
     */
    async #runStart$() {
        const resetCount = await this.#queueStore.resetStaleInProgress$();
        if (this.#stopped) return;
        if (resetCount > 0) {
            info(`Queue worker reset ${resetCount} stale in-progress item(s) to pending.`);
        }

        const completedOrphans = await this.#queueStore.completeOrphanedJobs$();
        for (const summary of completedOrphans) {
            try {
                this.#handleCompletedJob(summary);
            } catch (err) {
                error(`Failed to handle completed orphan job "${summary.testName}": ${err.message}`);
            }
        }
        if (this.#stopped) return;

        const prunedCount = await this.#queueStore.pruneCompletedJobs$(this.#jobRetentionMs);
        if (this.#stopped) return;
        if (prunedCount > 0) {
            info(`Queue worker pruned ${prunedCount} completed job(s).`);
        }

        this.#tickInterval = setInterval(() => {
            this.tick$().catch(err => error(`Queue worker tick error: ${err.message}`));
        }, this.#tickIntervalMs);

        this.#pruneInterval = setInterval(() => {
            this.#queueStore
                .pruneCompletedJobs$(this.#jobRetentionMs)
                .catch(err => error(`Queue worker prune error: ${err.message}`));
        }, this.#pruneIntervalMs);
    }

    /**
     * @returns {Promise<void>}
     */
    async stop$() {
        this.#stopped = true;
        if (this.#tickInterval) {
            clearInterval(this.#tickInterval);
            this.#tickInterval = null;
        }
        if (this.#pruneInterval) {
            clearInterval(this.#pruneInterval);
            this.#pruneInterval = null;
        }
        if (this.#startPromise) {
            await this.#startPromise.catch(() => {});
        }
        if (this.#activeTickPromise) {
            await this.#activeTickPromise.catch(() => {});
        }
    }

    /**
     * Processes at most one eligible queued item.
     *
     * @returns {Promise<boolean>} True if an item was claimed and processed.
     */
    async tick$() {
        if (this.#stopped || this.#isTicking) {
            return false;
        }

        this.#isTicking = true;
        const tickPromise = this.#runTick$();
        this.#activeTickPromise = tickPromise;

        try {
            return await tickPromise;
        } finally {
            if (this.#activeTickPromise === tickPromise) {
                this.#activeTickPromise = null;
            }
            this.#isTicking = false;
        }
    }

    /**
     * @returns {Promise<boolean>}
     */
    async #runTick$() {
        let item = null;

        try {
            const delay = this.#getSameDomainDelayMs();
            const nowMs = Date.now();
            const excludedDomains = new Set(this.#activeDomains);

            for (const [domain, lastRun] of this.#lastRunByDomain.entries()) {
                if (nowMs - lastRun < delay) {
                    excludedDomains.add(domain);
                }
            }

            item = await this.#queueStore.claimNextItem$(Array.from(excludedDomains));
            if (!item) {
                return false;
            }

            this.#activeDomains.add(item.domain);
            this.#lastRunByDomain.set(item.domain, Date.now());

            let statusCode = null;
            let requestError = null;

            try {
                const req = new this.#requestClass(item.url, {
                    method: item.method || 'GET',
                    timeout: this.#requestTimeoutMs,
                    discardBody: true
                });
                statusCode = await req.getResponseStatusCode$();
            } catch (err) {
                const code = err && err.code ? ` (${err.code})` : '';
                const msg = err && err.message ? err.message : 'Unknown error';
                requestError = `${msg}${code}`;
            }

            let itemFinished = false;

            if (requestError !== null) {
                const outcome = await this.#queueStore.failOrRetryItem$(item.id, {
                    httpStatus: null,
                    errorMessage: requestError,
                    retryDelayMs: this.#retryDelayMs
                });
                if (outcome && outcome.finalStatus === 'failed') {
                    itemFinished = true;
                    info(chalk.yellow(`Queued link failed (job #${item.jobId}): ${item.url} (${requestError})`));
                }
            } else if (matchesStatusCode(statusCode, item.validStatusCodes)) {
                await this.#queueStore.completeItem$(item.id, { httpStatus: statusCode });
                itemFinished = true;
            } else {
                const errorMessage = `Expected HTTP ${item.validStatusCodes.join(', ')}, got ${statusCode}`;
                const outcome = await this.#queueStore.failOrRetryItem$(item.id, {
                    httpStatus: statusCode,
                    errorMessage,
                    retryDelayMs: this.#retryDelayMs
                });
                if (outcome && outcome.finalStatus === 'failed') {
                    itemFinished = true;
                    info(chalk.yellow(`Queued link failed (job #${item.jobId}): ${item.url} (${errorMessage})`));
                }
            }

            const summary = await this.#queueStore.tryCompleteJob$(item.jobId);
            if (summary) {
                this.#handleCompletedJob(summary);
            } else if (itemFinished && this.#progressLogEvery > 0) {
                const progress = await this.#queueStore.getJobProgress$(item.jobId);
                if (progress && progress.pendingCount > 0) {
                    const completed = progress.passedCount + progress.failedCount;
                    if (completed > 0 && completed % this.#progressLogEvery === 0) {
                        const pct = Math.round((completed / progress.totalCount) * 100);
                        info(`Queue progress for "${progress.testName}" (job #${item.jobId}): ${completed}/${progress.totalCount} (${pct}%) - ${progress.passedCount} passed, ${progress.failedCount} failed, ${progress.pendingCount} pending`);
                    }
                }
            }

            return true;
        } finally {
            if (item) {
                this.#lastRunByDomain.set(item.domain, Date.now());
                this.#activeDomains.delete(item.domain);
            }
        }
    }

    /**
     * @param {{ testName: string, sourceUrl: string, totalCount: number, passedCount: number, failedCount: number, skippedCount: number, stoppedEarly: boolean, maxFailures: number|null, maxFailureStatusCodes: Array<number|string>|null, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }} summary
     */
    #handleCompletedJob(summary) {
        if (summary.failedCount > 0) {
            if (summary.stoppedEarly) {
                info(chalk.red(`Queued job "${summary.testName}" stopped early after ${summary.failedCount} failure(s): ${summary.passedCount} passed, ${summary.failedCount} failed, ${summary.skippedCount} skipped of ${summary.totalCount}.`));
            } else {
                info(chalk.red(`Queued job "${summary.testName}" finished: ${summary.passedCount}/${summary.totalCount} passed, ${summary.failedCount} failed.`));
            }
            if (this.#onJobFailed) {
                const message = QueueWorker.formatFailureMessage(summary, this.#maxFailuresInMessage);
                this.#onJobFailed(summary, message);
            }
        } else if (this.#onJobPassed) {
            this.#onJobPassed(summary);
        } else {
            info(chalk.green(`Queued job "${summary.testName}" finished: ${summary.passedCount}/${summary.totalCount} passed, 0 failed.`));
        }
    }

    /**
     * @param {{ testName: string, sourceUrl: string, totalCount: number, passedCount?: number, failedCount: number, skippedCount?: number, stoppedEarly?: boolean, maxFailures?: number|null, maxFailureStatusCodes?: Array<number|string>|null, failedItems: Array<{ url: string, httpStatus: number|null, errorMessage: string, attempts: number }> }} summary
     * @param {number} [maxFailures]
     * @returns {string}
     */
    static formatFailureMessage(summary, maxFailures = DEFAULT_MAX_FAILURES_IN_MESSAGE) {
        const shown = summary.failedItems.slice(0, maxFailures);
        const truncated = summary.failedItems.length > maxFailures;
        const statusFilter = Array.isArray(summary.maxFailureStatusCodes) && summary.maxFailureStatusCodes.length > 0
            ? ` matching ${summary.maxFailureStatusCodes.join(', ')}`
            : '';
        const header = summary.stoppedEarly
            ? `Test "${summary.testName}" failed for the URL "${summary.sourceUrl}". Stopped early after reaching failure threshold (${summary.maxFailures ?? summary.failedCount}${statusFilter}): ${summary.failedCount} failed, ${summary.passedCount ?? 0} passed, ${summary.skippedCount ?? 0} skipped of ${summary.totalCount} sitemap links${truncated ? ` (showing first ${maxFailures})` : ''}:`
            : `Test "${summary.testName}" failed for the URL "${summary.sourceUrl}". ${summary.failedCount} of ${summary.totalCount} sitemap links failed${truncated ? ` (showing first ${maxFailures})` : ''}:`;
        const lines = shown.map(item => `- ${item.url} (${item.errorMessage})`);

        if (truncated) {
            lines.push(`...and ${summary.failedItems.length - maxFailures} more failing URLs.`);
        }

        return [header, ...lines].join('\n');
    }
}
