import AbstractValidator from './AbstractValidator.js';
import { matchesStatusCode, normalizeStatusCodePatterns } from '../queue/statusCodePattern.js';

/**
 * Formats a redirect chain into a readable single-line hop trace.
 *
 * @param {Array<{url: string, statusCode: number, location: string}>} chain
 * @param {string} finalUrl
 * @returns {string}
 */
function formatChain(chain, finalUrl) {
    if (!chain || chain.length === 0) {
        return finalUrl || 'none';
    }
    const parts = chain.map((hop) => `${hop.url} --(${hop.statusCode})--> `);
    return `${parts.join('')}${finalUrl}`;
}

export default class HasRedirectChain extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {number} [options.minHops]
     * @param {number} [options.maxHops]
     * @param {string|RegExp} [options.expectedFinalUrl]
     * @param {string} [options.expectedFinalOrigin]
     * @param {Array<number|string|Array<number|string>>} [options.expectedStatuses]
     * @param {boolean} [options.forbidHttpDowngrade=false]
     */
    constructor(options = {}) {
        super();

        const minHops = options.minHops !== undefined ? options.minHops : null;
        const maxHops = options.maxHops !== undefined ? options.maxHops : null;

        if (minHops !== null && (!Number.isInteger(minHops) || minHops < 0)) {
            throw new Error('HasRedirectChain option "minHops" must be a non-negative integer.');
        }

        if (maxHops !== null && (!Number.isInteger(maxHops) || maxHops < 0)) {
            throw new Error('HasRedirectChain option "maxHops" must be a non-negative integer.');
        }

        if (minHops !== null && maxHops !== null && minHops > maxHops) {
            throw new Error('HasRedirectChain option "minHops" cannot exceed "maxHops".');
        }

        const expectedFinalUrl = options.expectedFinalUrl !== undefined ? options.expectedFinalUrl : null;
        if (expectedFinalUrl !== null && typeof expectedFinalUrl !== 'string' && !(expectedFinalUrl instanceof RegExp)) {
            throw new Error('HasRedirectChain option "expectedFinalUrl" must be a string or RegExp.');
        }

        let expectedFinalOrigin = null;
        if (options.expectedFinalOrigin !== undefined && options.expectedFinalOrigin !== null) {
            try {
                const parsed = new URL(options.expectedFinalOrigin);
                if (!parsed.origin || parsed.origin === 'null') {
                    throw new Error('missing origin');
                }
                expectedFinalOrigin = parsed.origin.toLowerCase();
            } catch {
                throw new Error(`HasRedirectChain option "expectedFinalOrigin" is not a valid URL: "${options.expectedFinalOrigin}".`);
            }
        }

        let expectedStatuses = null;
        if (options.expectedStatuses !== undefined && options.expectedStatuses !== null) {
            if (!Array.isArray(options.expectedStatuses)) {
                throw new Error('HasRedirectChain option "expectedStatuses" must be an array.');
            }
            expectedStatuses = options.expectedStatuses.map((item, idx) => {
                const normalized = normalizeStatusCodePatterns(item, {
                    defaultValue: null,
                    optionName: `expectedStatuses[${idx}]`
                });
                if (!normalized) {
                    throw new Error(`HasRedirectChain option "expectedStatuses[${idx}]" must be an HTTP status code or wildcard pattern.`);
                }
                return normalized;
            });
        }

        this.#options = {
            minHops,
            maxHops,
            expectedFinalUrl,
            expectedFinalOrigin,
            expectedStatuses,
            forbidHttpDowngrade: options.forbidHttpDowngrade ?? false
        };
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const request = this.getRequest();

        if (!request || typeof request.getRedirectChain$ !== 'function' || typeof request.getFinalUrl$ !== 'function') {
            this.#errorMessage = 'Request driver does not support redirect chain tracking (missing getRedirectChain$()/getFinalUrl$()).';
            return false;
        }

        const chain = await request.getRedirectChain$();
        const finalUrl = await request.getFinalUrl$();
        const trace = formatChain(chain, finalUrl);

        if (this.#options.forbidHttpDowngrade) {
            for (const hop of chain) {
                let fromProto;
                let toProto;
                try {
                    fromProto = new URL(hop.url).protocol;
                    toProto = new URL(hop.location).protocol;
                } catch {
                    this.#errorMessage = `Invalid URL in redirect hop: "${hop.url}" -> "${hop.location}". Chain: ${trace}`;
                    return false;
                }
                if (fromProto === 'https:' && toProto === 'http:') {
                    this.#errorMessage = `Insecure HTTPS-to-HTTP redirect downgrade detected: ${hop.url} -> ${hop.location}. Chain: ${trace}`;
                    return false;
                }
            }
        }

        if (this.#options.minHops !== null && chain.length < this.#options.minHops) {
            this.#errorMessage = `Expected at least ${this.#options.minHops} redirect hop(s), got ${chain.length}. Chain: ${trace}`;
            return false;
        }

        if (this.#options.maxHops !== null && chain.length > this.#options.maxHops) {
            this.#errorMessage = `Expected at most ${this.#options.maxHops} redirect hop(s), got ${chain.length}. Chain: ${trace}`;
            return false;
        }

        if (this.#options.expectedStatuses !== null) {
            const expected = this.#options.expectedStatuses;
            if (chain.length !== expected.length) {
                this.#errorMessage = `Redirect status chain length mismatch. Expected ${expected.length} hop(s), got ${chain.length}. Chain: ${trace}`;
                return false;
            }
            for (let i = 0; i < expected.length; i++) {
                if (!matchesStatusCode(chain[i].statusCode, expected[i])) {
                    this.#errorMessage = `Redirect hop #${i + 1} status mismatch. Expected: ${expected[i].join(', ')}. Got: ${chain[i].statusCode}. Chain: ${trace}`;
                    return false;
                }
            }
        }

        if (this.#options.expectedFinalOrigin !== null) {
            let actualOrigin = null;
            try {
                actualOrigin = new URL(finalUrl).origin.toLowerCase();
            } catch {
                this.#errorMessage = `Invalid final URL "${finalUrl}". Chain: ${trace}`;
                return false;
            }
            if (actualOrigin !== this.#options.expectedFinalOrigin) {
                this.#errorMessage = `Final redirect origin mismatch. Expected: ${this.#options.expectedFinalOrigin}. Got: ${actualOrigin}. Chain: ${trace}`;
                return false;
            }
        }

        if (this.#options.expectedFinalUrl !== null) {
            const expected = this.#options.expectedFinalUrl;
            if (expected instanceof RegExp) {
                expected.lastIndex = 0;
                if (!expected.test(finalUrl)) {
                    this.#errorMessage = `Final URL "${finalUrl}" did not match ${expected}. Chain: ${trace}`;
                    return false;
                }
            } else if (finalUrl !== expected) {
                this.#errorMessage = `Final URL mismatch. Expected: "${expected}". Got: "${finalUrl}". Chain: ${trace}`;
                return false;
            }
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
