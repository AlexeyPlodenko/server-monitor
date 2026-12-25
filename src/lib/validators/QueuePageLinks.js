import AbstractValidator from './AbstractValidator.js';
import {
    ACTIVE_LINK_RELS,
    PASSIVE_LINK_RELS,
    hasRelToken,
    parseHtmlTags,
    parseSrcsetUrls
} from '../htmlParser.js';
import { info } from '../helpers.js';
import {
    normalizeDelayBetweenRequestsMs,
    normalizeMaxAttempts,
    normalizeMaxFailures,
    normalizeStatusCodePatterns
} from '../queue/statusCodePattern.js';

const ASSET_LINK_RELS = new Set([...ACTIVE_LINK_RELS, ...PASSIVE_LINK_RELS]);

export default class QueuePageLinks extends AbstractValidator {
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
    #includeLinks;
    #includeAssets;
    #includeExternal;
    #ignorePatterns;
    #maxUrls;
    #allowEmpty;
    #errorMessage = '';
    #deferred = false;

    /**
     * @param {Object} [options={}]
     * @param {number|string|Array<number|string>} [options.validStatusCodes=[200]]
     * @param {number} [options.delayBetweenRequestsMs=3000]
     * @param {number} [options.maxAttempts=2]
     * @param {number|null} [options.maxFailures=5]
     * @param {number|string|Array<number|string>|null} [options.maxFailureStatusCodes=null]
     * @param {string} [options.method='GET']
     * @param {boolean} [options.includeLinks=true]
     * @param {boolean} [options.includeAssets=true]
     * @param {boolean} [options.includeExternal=false]
     * @param {RegExp[]} [options.ignorePatterns=[]]
     * @param {number} [options.maxUrls=500]
     * @param {boolean} [options.allowEmpty=false]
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

        this.#includeLinks = options.includeLinks ?? true;
        this.#includeAssets = options.includeAssets ?? true;
        if (!this.#includeLinks && !this.#includeAssets) {
            throw new Error('QueuePageLinks requires at least one of "includeLinks" or "includeAssets" to be true.');
        }

        this.#includeExternal = options.includeExternal ?? false;

        const ignorePatterns = options.ignorePatterns !== undefined ? options.ignorePatterns : [];
        if (!Array.isArray(ignorePatterns)) {
            throw new Error('QueuePageLinks option "ignorePatterns" must be an array of RegExp instances.');
        }
        for (const pattern of ignorePatterns) {
            if (!(pattern instanceof RegExp)) {
                throw new Error('QueuePageLinks option "ignorePatterns" must contain only RegExp instances.');
            }
        }
        this.#ignorePatterns = ignorePatterns;

        const maxUrls = options.maxUrls !== undefined ? options.maxUrls : 500;
        if (!Number.isInteger(maxUrls) || maxUrls < 1) {
            throw new Error('QueuePageLinks option "maxUrls" must be a positive integer.');
        }
        this.#maxUrls = maxUrls;
        this.#allowEmpty = options.allowEmpty ?? false;
    }

    /**
     * @param {import('../queue/QueueStore.js').default} queueStore
     * @returns {QueuePageLinks}
     */
    setQueueStore(queueStore) {
        this.#queueStore = queueStore;
        return this;
    }

    /**
     * @returns {boolean}
     */
    isDeferred() {
        return this.#deferred;
    }

    /**
     * Extracts unique absolute HTTP/HTTPS page links and/or asset URLs from HTML.
     *
     * @param {string} html
     * @param {string} pageUrl
     * @param {Object} [options={}]
     * @param {boolean} [options.includeLinks=true]
     * @param {boolean} [options.includeAssets=true]
     * @param {boolean} [options.includeExternal=false]
     * @param {RegExp[]} [options.ignorePatterns=[]]
     * @param {number} [options.maxUrls=500]
     * @returns {string[]}
     */
    static extractPageUrls(html, pageUrl, options = {}) {
        const includeLinks = options.includeLinks ?? true;
        const includeAssets = options.includeAssets ?? true;
        const includeExternal = options.includeExternal ?? false;
        const ignorePatterns = options.ignorePatterns ?? [];
        const maxUrls = options.maxUrls ?? 500;

        const pageUrlObj = new URL(pageUrl);
        const pageHostname = pageUrlObj.hostname.toLowerCase();
        const tags = parseHtmlTags(html);

        // Resolve <base href="..."> if present
        let baseUrl = pageUrlObj.toString();
        for (const { tagName, attrs } of tags) {
            if (tagName === 'base' && attrs.href) {
                try {
                    const resolvedBase = new URL(attrs.href, pageUrlObj);
                    if (resolvedBase.protocol === 'http:' || resolvedBase.protocol === 'https:') {
                        baseUrl = resolvedBase.toString();
                    }
                } catch {
                    // Ignore malformed <base href>
                }
                break;
            }
        }

        const seen = new Set();
        const urls = [];

        const addCandidate = (raw) => {
            if (urls.length >= maxUrls || !raw || typeof raw !== 'string') return;
            const trimmed = raw.trim();
            if (!trimmed || trimmed.startsWith('#')) return;

            let parsed;
            try {
                parsed = new URL(trimmed, baseUrl);
            } catch {
                return;
            }

            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

            parsed.hash = '';
            const normalized = parsed.toString();

            if (!includeExternal && parsed.hostname.toLowerCase() !== pageHostname) {
                return;
            }

            for (const pattern of ignorePatterns) {
                pattern.lastIndex = 0;
                if (pattern.test(normalized)) {
                    return;
                }
            }

            if (seen.has(normalized)) return;
            seen.add(normalized);
            urls.push(normalized);
        };

        for (const { tagName, attrs } of tags) {
            if (includeLinks) {
                if ((tagName === 'a' || tagName === 'area') && attrs.href) {
                    addCandidate(attrs.href);
                }
            }

            if (includeAssets) {
                if (tagName === 'img') {
                    if (attrs.src) addCandidate(attrs.src);
                    if (attrs.srcset) {
                        for (const candidate of parseSrcsetUrls(attrs.srcset)) {
                            addCandidate(candidate);
                        }
                    }
                } else if (tagName === 'script' && attrs.src) {
                    addCandidate(attrs.src);
                } else if (tagName === 'link' && attrs.href && hasRelToken(attrs.rel, ASSET_LINK_RELS)) {
                    addCandidate(attrs.href);
                } else if (tagName === 'iframe' && attrs.src) {
                    addCandidate(attrs.src);
                } else if (tagName === 'source') {
                    if (attrs.src) addCandidate(attrs.src);
                    if (attrs.srcset) {
                        for (const candidate of parseSrcsetUrls(attrs.srcset)) {
                            addCandidate(candidate);
                        }
                    }
                } else if (tagName === 'video') {
                    if (attrs.src) addCandidate(attrs.src);
                    if (attrs.poster) addCandidate(attrs.poster);
                } else if (tagName === 'audio' && attrs.src) {
                    addCandidate(attrs.src);
                } else if (tagName === 'embed' && attrs.src) {
                    addCandidate(attrs.src);
                } else if (tagName === 'object' && attrs.data) {
                    addCandidate(attrs.data);
                }
            }
        }

        return urls;
    }

    /**
     * @returns {Promise<string>}
     */
    async getValue$() {
        return this.getRequest().getResponseText$();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        this.#deferred = false;

        if (!this.#queueStore) {
            this.#errorMessage = 'Queue store is not configured for QueuePageLinks.';
            return false;
        }

        const request = this.getRequest();
        let pageUrl = '';
        if (request && typeof request.getFinalUrl$ === 'function') {
            pageUrl = await request.getFinalUrl$();
        }
        if (!pageUrl && request && typeof request.getUrl === 'function') {
            pageUrl = request.getUrl();
        }
        if (!pageUrl) {
            pageUrl = this.getTestUrl() || '';
        }

        if (!pageUrl) {
            this.#errorMessage = 'Cannot extract page links: unable to determine page URL.';
            return false;
        }

        const html = await this.getValue$();
        const urls = QueuePageLinks.extractPageUrls(html, pageUrl, {
            includeLinks: this.#includeLinks,
            includeAssets: this.#includeAssets,
            includeExternal: this.#includeExternal,
            ignorePatterns: this.#ignorePatterns,
            maxUrls: this.#maxUrls
        });

        if (urls.length === 0) {
            if (this.#allowEmpty) {
                return true;
            }
            this.#errorMessage = `No checkable links or assets found on "${pageUrl}".`;
            return false;
        }

        const items = urls.map((url) => ({
            url,
            domain: new URL(url).hostname,
            validStatusCodes: this.#validStatusCodes,
            method: this.#method
        }));

        const testName = this.getTestName() || pageUrl;
        const sourceUrl = this.getTestUrl() || pageUrl;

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
            info(`Skipped enqueueing page links for "${testName}": an active job is already queued or running.`);
        } else {
            info(`Enqueued ${result.enqueued} page link(s)/asset(s) for "${testName}" (job #${result.jobId}).`);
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
