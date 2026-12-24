import IsValidSitemapXml from "./IsValidSitemapXml.js";
import { info } from "../helpers.js";
import {
    normalizeDelayBetweenRequestsMs,
    normalizeMaxAttempts,
    normalizeMaxFailures,
    normalizeStatusCodePatterns
} from "../queue/statusCodePattern.js";

export default class QueueSitemapLinks extends IsValidSitemapXml {
    /**
     * @type {import('../queue/QueueStore.js').default|null}
     */
    #queueStore = null;

    #validStatusCodes;
    #delayBetweenRequestsMs;
    #maxAttempts;
    #maxFailures;
    #maxFailureStatusCodes;
    #method;
    #errorMessage = '';
    #deferred = false;

    /**
     * @param {Object} [options]
     * @param {number|string|Array<number|string>} [options.validStatusCodes=[200]]
     * @param {number} [options.delayBetweenRequestsMs=3000]
     * @param {number} [options.maxAttempts=2]
     * @param {number|null} [options.maxFailures=5] Early-stop failure threshold (0 or null disables early stopping).
     * @param {number|string|Array<number|string>|null} [options.maxFailureStatusCodes=null] Status codes/wildcards (e.g. '5xx', '50x') counted toward maxFailures (null = all failures).
     * @param {string} [options.method='GET']
     */
    constructor(options = {}) {
        super();

        this.#validStatusCodes = normalizeStatusCodePatterns(options.validStatusCodes, {
            defaultValue: [200],
            optionName: 'validStatusCodes'
        });
        this.#delayBetweenRequestsMs = normalizeDelayBetweenRequestsMs(options.delayBetweenRequestsMs);
        this.#maxAttempts = normalizeMaxAttempts(options.maxAttempts);
        this.#maxFailures = normalizeMaxFailures(options.maxFailures);
        this.#maxFailureStatusCodes = normalizeStatusCodePatterns(options.maxFailureStatusCodes, {
            defaultValue: null,
            optionName: 'maxFailureStatusCodes'
        });
        this.#method = options.method ?? 'GET';
    }

    /**
     * @param {import('../queue/QueueStore.js').default} queueStore
     * @returns {QueueSitemapLinks}
     */
    setQueueStore(queueStore) {
        this.#queueStore = queueStore;
        return this;
    }

    /**
     * Signals that validation handed work off to the background queue, so the
     * test runner should postpone emitting a final "passed" message.
     *
     * @returns {boolean}
     */
    isDeferred() {
        return this.#deferred;
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        this.#deferred = false;
        const parentValid = await super.isValid$();
        if (!parentValid) {
            this.#errorMessage = await super.errorMessage$();
            return false;
        }

        const text = await this.getValue$();
        const { type, urls } = IsValidSitemapXml.extractPageUrls(text);

        if (type !== 'urlset') {
            this.#errorMessage = 'QueueSitemapLinks currently supports <urlset> sitemaps only.';
            return false;
        }

        if (!this.#queueStore) {
            this.#errorMessage = 'Queue store is not configured for QueueSitemapLinks.';
            return false;
        }

        const items = [];
        for (const url of urls) {
            let parsed;
            try {
                parsed = new URL(url);
            } catch {
                this.#errorMessage = `Invalid sitemap URL: "${url}"`;
                return false;
            }

            items.push({
                url,
                domain: parsed.hostname,
                validStatusCodes: this.#validStatusCodes,
                method: this.#method
            });
        }

        const fallbackUrl = this.getRequest() && typeof this.getRequest().getUrl === 'function'
            ? this.getRequest().getUrl()
            : '';
        const testName = this.getTestName() || fallbackUrl;
        const sourceUrl = this.getTestUrl() || fallbackUrl;

        const result = await this.#queueStore.enqueueJob$({
            testName,
            sourceUrl,
            items,
            maxAttempts: this.#maxAttempts,
            delayBetweenRequestsMs: this.#delayBetweenRequestsMs,
            maxFailures: this.#maxFailures,
            maxFailureStatusCodes: this.#maxFailureStatusCodes
        });

        if (result.skipped) {
            info(`Skipped enqueueing sitemap links for "${testName}": an active job is already queued or running.`);
        } else {
            info(`Enqueued ${result.enqueued} sitemap link(s) for "${testName}" (job #${result.jobId}).`);
        }

        this.#deferred = true;
        return true;
    }

    /**
     * @returns {Promise<string>}
     */
    async errorMessage$() {
        return this.#errorMessage;
    }
}
