import AbstractValidator from './AbstractValidator.js';
import {
    ACTIVE_LINK_RELS,
    PASSIVE_LINK_RELS,
    extractCssUrls,
    extractTagContents,
    hasRelToken,
    parseHtmlTags,
    parseSrcsetUrls
} from '../htmlParser.js';

export default class HasNoMixedContent extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {boolean} [options.onlyOnHttps=true]
     * @param {boolean} [options.checkActiveOnly=false]
     * @param {RegExp[]} [options.ignorePatterns=[]]
     * @param {number} [options.maxReported=10]
     */
    constructor(options = {}) {
        super();

        const ignorePatterns = options.ignorePatterns !== undefined ? options.ignorePatterns : [];
        if (!Array.isArray(ignorePatterns)) {
            throw new Error('HasNoMixedContent option "ignorePatterns" must be an array of RegExp instances.');
        }
        for (const pattern of ignorePatterns) {
            if (!(pattern instanceof RegExp)) {
                throw new Error('HasNoMixedContent option "ignorePatterns" must contain only RegExp instances.');
            }
        }

        const maxReported = options.maxReported !== undefined ? options.maxReported : 10;
        if (!Number.isInteger(maxReported) || maxReported < 1) {
            throw new Error('HasNoMixedContent option "maxReported" must be a positive integer.');
        }

        this.#options = {
            onlyOnHttps: options.onlyOnHttps ?? true,
            checkActiveOnly: options.checkActiveOnly ?? false,
            ignorePatterns,
            maxReported
        };
    }

    /**
     * Checks whether a URL should be flagged as insecure mixed content.
     *
     * @param {string} url
     * @returns {boolean}
     */
    #isInsecureHttpUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const trimmed = url.trim();
        if (!/^http:\/\//i.test(trimmed)) return false;

        for (const pattern of this.#options.ignorePatterns) {
            pattern.lastIndex = 0;
            if (pattern.test(trimmed)) {
                return false;
            }
        }

        return true;
    }

    /**
     * Determines the effective page URL (final URL after redirects when supported).
     *
     * @param {Object} request
     * @returns {Promise<string>}
     */
    async #getPageUrl$(request) {
        if (request && typeof request.getFinalUrl$ === 'function') {
            const finalUrl = await request.getFinalUrl$();
            if (finalUrl) return finalUrl;
        }
        return request && typeof request.getUrl === 'function' ? request.getUrl() : '';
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
        const request = this.getRequest();
        const pageUrl = await this.#getPageUrl$(request);

        if (this.#options.onlyOnHttps && !/^https:\/\//i.test(pageUrl || '')) {
            return true;
        }

        const html = await this.getValue$();
        const tags = parseHtmlTags(html);
        const found = [];
        const seen = new Set();

        const record = (url, context) => {
            if (!this.#isInsecureHttpUrl(url)) return;
            const trimmed = url.trim();
            const key = `${trimmed}|${context}`;
            if (seen.has(key)) return;
            seen.add(key);
            found.push({ url: trimmed, context });
        };

        for (const { tagName, attrs } of tags) {
            // Active mixed content
            if (tagName === 'script' && attrs.src) {
                record(attrs.src, 'script');
            } else if (tagName === 'iframe' && attrs.src) {
                record(attrs.src, 'iframe');
            } else if (tagName === 'object' && attrs.data) {
                record(attrs.data, 'object');
            } else if (tagName === 'embed' && attrs.src) {
                record(attrs.src, 'embed');
            } else if (tagName === 'link' && attrs.href && hasRelToken(attrs.rel, ACTIVE_LINK_RELS)) {
                record(attrs.href, `link:${attrs.rel}`);
            }

            if (this.#options.checkActiveOnly) {
                continue;
            }

            // Passive mixed content
            if (tagName === 'img') {
                if (attrs.src) record(attrs.src, 'img');
                if (attrs.srcset) {
                    for (const candidate of parseSrcsetUrls(attrs.srcset)) {
                        record(candidate, 'img:srcset');
                    }
                }
            } else if (tagName === 'source') {
                if (attrs.src) record(attrs.src, 'source');
                if (attrs.srcset) {
                    for (const candidate of parseSrcsetUrls(attrs.srcset)) {
                        record(candidate, 'source:srcset');
                    }
                }
            } else if (tagName === 'audio' && attrs.src) {
                record(attrs.src, 'audio');
            } else if (tagName === 'video') {
                if (attrs.src) record(attrs.src, 'video');
                if (attrs.poster) record(attrs.poster, 'video:poster');
            } else if (tagName === 'link' && attrs.href && hasRelToken(attrs.rel, PASSIVE_LINK_RELS)) {
                record(attrs.href, `link:${attrs.rel}`);
            }

            if (attrs.style) {
                for (const cssUrl of extractCssUrls(attrs.style)) {
                    record(cssUrl, `${tagName}:style`);
                }
            }
        }

        if (!this.#options.checkActiveOnly) {
            for (const styleBlock of extractTagContents(html, 'style')) {
                for (const cssUrl of extractCssUrls(styleBlock)) {
                    record(cssUrl, 'style');
                }
            }
        }

        if (found.length > 0) {
            const shown = found.slice(0, this.#options.maxReported);
            const list = shown.map((item) => `${item.url} [${item.context}]`).join(', ');
            const extra = found.length > this.#options.maxReported
                ? ` (+${found.length - this.#options.maxReported} more)`
                : '';
            this.#errorMessage = `Mixed content detected (${found.length} insecure http:// reference(s)): ${list}${extra}.`;
            return false;
        }

        return true;
    }

    /**
     * @returns {Promise<string>}
     */
    async errorMessage$() {
        return this.#errorMessage;
    }
}
