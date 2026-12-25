import IsValidSitemapXml from "./IsValidSitemapXml.js";
import IsValidXml from "./IsValidXml.js";
import JsFetch from "../requests/JsFetch.js";
import { info } from "../helpers.js";
import {
    normalizeDelayBetweenRequestsMs,
    normalizeMaxAttempts,
    normalizeMaxFailures,
    normalizeStatusCodePatterns
} from "../queue/statusCodePattern.js";

/**
 * Validates that an optional integer option is >= 1.
 *
 * @param {*} value
 * @param {number} defaultValue
 * @param {string} optionName
 * @returns {number}
 */
function normalizePositiveInteger(value, defaultValue, optionName) {
    if (value === undefined) {
        return defaultValue;
    }
    if (!Number.isInteger(value) || value < 1) {
        throw new Error(`${optionName} must be a positive integer.`);
    }
    return value;
}

/**
 * Default sitemap fetcher using JsFetch.
 *
 * @param {string} url
 * @returns {Promise<string>}
 */
async function defaultFetchSitemap$(url) {
    const req = new JsFetch(url, { timeout: 15000, followRedirects: true });
    try {
        const statusCode = await req.getResponseStatusCode$();
        if (statusCode !== 200) {
            throw new Error(`Expected HTTP 200, got ${statusCode}.`);
        }
        return await req.getResponseText$();
    } finally {
        req.close();
    }
}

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
    #followSitemapIndex;
    #maxDepth;
    #maxSubSitemaps;
    #maxUrls;
    #fetchSitemap$;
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
     * @param {boolean} [options.followSitemapIndex=false]
     * @param {number} [options.maxDepth=2]
     * @param {number} [options.maxSubSitemaps=25]
     * @param {number} [options.maxUrls=50000]
     * @param {(url: string) => Promise<string>} [options.fetchSitemap$]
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
        this.#followSitemapIndex = options.followSitemapIndex ?? false;
        this.#maxDepth = normalizePositiveInteger(options.maxDepth, 2, 'maxDepth');
        this.#maxSubSitemaps = normalizePositiveInteger(options.maxSubSitemaps, 25, 'maxSubSitemaps');
        this.#maxUrls = normalizePositiveInteger(options.maxUrls, 50000, 'maxUrls');

        if (options.fetchSitemap$ !== undefined && typeof options.fetchSitemap$ !== 'function') {
            throw new Error('fetchSitemap$ must be a function.');
        }
        this.#fetchSitemap$ = options.fetchSitemap$ ?? defaultFetchSitemap$;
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
     * Recursively collects unique page URLs from a `<sitemapindex>` tree.
     *
     * @param {string} xmlText
     * @param {number} depth
     * @param {Set<string>} visitedSitemaps
     * @param {Set<string>} collectedUrls
     * @param {{ count: number }} subSitemapCounter
     * @returns {Promise<string|null>} Error message if failed, or null on success.
     */
    async #collectFromIndex$(xmlText, depth, visitedSitemaps, collectedUrls, subSitemapCounter) {
        if (depth > this.#maxDepth) {
            return `Nested sitemap index exceeds maxDepth (${this.#maxDepth}).`;
        }

        const { urls: childSitemapUrls } = IsValidSitemapXml.extractSitemapUrls(xmlText);
        for (const childUrl of childSitemapUrls) {
            if (collectedUrls.size >= this.#maxUrls) {
                return null;
            }
            if (visitedSitemaps.has(childUrl)) {
                continue;
            }
            if (subSitemapCounter.count >= this.#maxSubSitemaps) {
                return `Sitemap index exceeds maxSubSitemaps limit (${this.#maxSubSitemaps}).`;
            }

            visitedSitemaps.add(childUrl);
            subSitemapCounter.count++;

            let childXml;
            try {
                childXml = await this.#fetchSitemap$(childUrl);
            } catch (err) {
                return `Failed to fetch child sitemap "${childUrl}": ${err.message}`;
            }

            const xmlCheck = IsValidXml.parseXml(childXml);
            if (!xmlCheck.valid) {
                return `Child sitemap "${childUrl}" invalid XML: ${xmlCheck.error}`;
            }

            const sitemapCheck = IsValidSitemapXml.parseSitemapStructure(childXml);
            if (!sitemapCheck.valid) {
                return `Child sitemap "${childUrl}" invalid structure: ${sitemapCheck.error}`;
            }

            const childExtracted = IsValidSitemapXml.extractPageUrls(childXml);
            if (childExtracted.type === 'sitemapindex') {
                const nestedErr = await this.#collectFromIndex$(childXml, depth + 1, visitedSitemaps, collectedUrls, subSitemapCounter);
                if (nestedErr) {
                    return nestedErr;
                }
            } else if (childExtracted.type === 'urlset') {
                for (const pageUrl of childExtracted.urls) {
                    if (collectedUrls.size >= this.#maxUrls) {
                        return null;
                    }
                    collectedUrls.add(pageUrl);
                }
            }
        }

        return null;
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
        const { type, urls: directUrls } = IsValidSitemapXml.extractPageUrls(text);

        if (type === 'sitemapindex' && !this.#followSitemapIndex) {
            this.#errorMessage = 'QueueSitemapLinks currently supports <urlset> sitemaps only.';
            return false;
        }

        if (type !== 'urlset' && type !== 'sitemapindex') {
            this.#errorMessage = 'QueueSitemapLinks currently supports <urlset> sitemaps only.';
            return false;
        }

        if (!this.#queueStore) {
            this.#errorMessage = 'Queue store is not configured for QueueSitemapLinks.';
            return false;
        }

        const fallbackUrl = this.getRequest() && typeof this.getRequest().getUrl === 'function'
            ? this.getRequest().getUrl()
            : '';
        const testName = this.getTestName() || fallbackUrl;
        const sourceUrl = this.getTestUrl() || fallbackUrl;

        let urls;
        if (type === 'urlset') {
            urls = directUrls.slice(0, this.#maxUrls);
        } else {
            const visitedSitemaps = new Set();
            if (sourceUrl) {
                visitedSitemaps.add(sourceUrl);
            }
            const request = this.getRequest();
            if (request && typeof request.getFinalUrl$ === 'function') {
                const finalUrl = await request.getFinalUrl$();
                if (finalUrl) {
                    visitedSitemaps.add(finalUrl);
                }
            }
            const collectedUrls = new Set();
            const collectErr = await this.#collectFromIndex$(
                text,
                1,
                visitedSitemaps,
                collectedUrls,
                { count: 0 }
            );
            if (collectErr) {
                this.#errorMessage = collectErr;
                return false;
            }
            if (collectedUrls.size === 0) {
                this.#errorMessage = 'No page URLs found in nested sitemap index.';
                return false;
            }
            urls = [...collectedUrls];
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
