import AbstractValidator from './AbstractValidator.js';
import { getHeaderValue } from './HasHeader.js';
import { decodeHtmlEntities, extractTagContents, hasRelToken, parseHtmlTags } from '../htmlParser.js';

const DEFAULT_OG_PROPERTIES = ['og:title', 'og:description', 'og:image'];
const NOINDEX_RE = /\b(?:noindex|none)\b/i;

/**
 * Validates optional non-negative integer length option.
 *
 * @param {*} value
 * @param {string} name
 * @returns {number|null}
 */
function validateLengthOption(value, name) {
    if (value === undefined || value === null) {
        return null;
    }
    if (!Number.isInteger(value) || value < 0) {
        throw new Error(`HasSeoMeta option "${name}" must be a non-negative integer.`);
    }
    return value;
}

export default class HasSeoMeta extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {boolean} [options.forbidNoIndex=true]
     * @param {boolean} [options.checkRobotsHeader=true]
     * @param {boolean} [options.requireTitle=true]
     * @param {number|null} [options.minTitleLength=null]
     * @param {number|null} [options.maxTitleLength=null]
     * @param {boolean} [options.requireDescription=true]
     * @param {number|null} [options.minDescriptionLength=null]
     * @param {number|null} [options.maxDescriptionLength=null]
     * @param {boolean} [options.requireCanonical=false]
     * @param {string|RegExp|null} [options.expectedCanonical=null]
     * @param {boolean|string[]} [options.requireOpenGraph=false]
     */
    constructor(options = {}) {
        super();

        const minTitleLength = validateLengthOption(options.minTitleLength, 'minTitleLength');
        const maxTitleLength = validateLengthOption(options.maxTitleLength, 'maxTitleLength');
        if (minTitleLength !== null && maxTitleLength !== null && minTitleLength > maxTitleLength) {
            throw new Error('HasSeoMeta option "minTitleLength" cannot exceed "maxTitleLength".');
        }

        const minDescriptionLength = validateLengthOption(options.minDescriptionLength, 'minDescriptionLength');
        const maxDescriptionLength = validateLengthOption(options.maxDescriptionLength, 'maxDescriptionLength');
        if (minDescriptionLength !== null && maxDescriptionLength !== null && minDescriptionLength > maxDescriptionLength) {
            throw new Error('HasSeoMeta option "minDescriptionLength" cannot exceed "maxDescriptionLength".');
        }

        const expectedCanonical = options.expectedCanonical !== undefined ? options.expectedCanonical : null;
        if (expectedCanonical !== null && typeof expectedCanonical !== 'string' && !(expectedCanonical instanceof RegExp)) {
            throw new Error('HasSeoMeta option "expectedCanonical" must be a string, RegExp, or null.');
        }

        let openGraphProperties = [];
        if (options.requireOpenGraph === true) {
            openGraphProperties = [...DEFAULT_OG_PROPERTIES];
        } else if (Array.isArray(options.requireOpenGraph)) {
            if (options.requireOpenGraph.length === 0) {
                throw new Error('HasSeoMeta option "requireOpenGraph" must not be an empty array.');
            }
            for (const prop of options.requireOpenGraph) {
                if (typeof prop !== 'string' || prop.trim().length === 0) {
                    throw new Error('HasSeoMeta option "requireOpenGraph" must contain only non-empty strings.');
                }
            }
            openGraphProperties = options.requireOpenGraph.map((p) => p.trim().toLowerCase());
        } else if (options.requireOpenGraph !== undefined && options.requireOpenGraph !== false) {
            throw new Error('HasSeoMeta option "requireOpenGraph" must be a boolean or an array of property names.');
        }

        this.#options = {
            forbidNoIndex: options.forbidNoIndex ?? true,
            checkRobotsHeader: options.checkRobotsHeader ?? true,
            requireTitle: options.requireTitle ?? true,
            minTitleLength,
            maxTitleLength,
            requireDescription: options.requireDescription ?? true,
            minDescriptionLength,
            maxDescriptionLength,
            requireCanonical: options.requireCanonical ?? false,
            expectedCanonical,
            openGraphProperties
        };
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
        const html = await this.getValue$();
        const tags = parseHtmlTags(html);
        const violations = [];
        const opts = this.#options;

        // Collect meta and canonical tags
        const ogMap = new Map();
        let metaDescription = null;
        let canonicalHref = null;
        let hasNoIndexMeta = false;
        let noIndexSource = null;

        for (const { tagName, attrs } of tags) {
            if (tagName === 'meta') {
                const name = (attrs.name || '').trim().toLowerCase();
                const property = (attrs.property || '').trim().toLowerCase();
                const content = (attrs.content || '').trim();

                if ((name === 'robots' || name === 'googlebot') && NOINDEX_RE.test(content)) {
                    hasNoIndexMeta = true;
                    noIndexSource = `<meta name="${name}" content="${content}">`;
                }

                if (name === 'description' && metaDescription === null) {
                    metaDescription = content;
                }

                if (property && content && !ogMap.has(property)) {
                    ogMap.set(property, content);
                }
            } else if (tagName === 'link' && hasRelToken(attrs.rel, 'canonical') && canonicalHref === null) {
                canonicalHref = (attrs.href || '').trim();
            }
        }

        // 1. noindex checks
        if (opts.forbidNoIndex) {
            if (hasNoIndexMeta) {
                violations.push(`forbidden noindex directive found in ${noIndexSource}`);
            }

            if (opts.checkRobotsHeader && typeof request.getResponseHeaders$ === 'function') {
                const headers = await request.getResponseHeaders$();
                const xRobots = getHeaderValue(headers, 'x-robots-tag');
                if (xRobots && NOINDEX_RE.test(xRobots)) {
                    violations.push(`forbidden noindex directive found in X-Robots-Tag header ("${xRobots}")`);
                }
            }
        }

        // 2. <title> checks (skip <svg><title> icon labels)
        const titles = extractTagContents(html, 'title', { skipContainers: ['svg'] });
        const titleText = titles.length > 0 ? decodeHtmlEntities(titles[0]).replace(/\s+/g, ' ').trim() : '';
        if (opts.requireTitle && titleText.length === 0) {
            violations.push('missing or empty <title> tag');
        } else if (titleText.length > 0) {
            if (opts.minTitleLength !== null && titleText.length < opts.minTitleLength) {
                violations.push(`<title> length ${titleText.length} is below minimum ${opts.minTitleLength}`);
            }
            if (opts.maxTitleLength !== null && titleText.length > opts.maxTitleLength) {
                violations.push(`<title> length ${titleText.length} exceeds maximum ${opts.maxTitleLength}`);
            }
        }

        // 3. <meta name="description"> checks
        if (opts.requireDescription && (!metaDescription || metaDescription.length === 0)) {
            violations.push('missing or empty <meta name="description"> tag');
        } else if (metaDescription && metaDescription.length > 0) {
            if (opts.minDescriptionLength !== null && metaDescription.length < opts.minDescriptionLength) {
                violations.push(`meta description length ${metaDescription.length} is below minimum ${opts.minDescriptionLength}`);
            }
            if (opts.maxDescriptionLength !== null && metaDescription.length > opts.maxDescriptionLength) {
                violations.push(`meta description length ${metaDescription.length} exceeds maximum ${opts.maxDescriptionLength}`);
            }
        }

        // 4. <link rel="canonical"> checks
        if (opts.requireCanonical || opts.expectedCanonical !== null) {
            if (!canonicalHref) {
                violations.push('missing or empty <link rel="canonical"> tag');
            } else {
                let parsedCanonical = null;
                try {
                    parsedCanonical = new URL(canonicalHref);
                } catch {
                    violations.push(`invalid canonical URL "${canonicalHref}"`);
                }

                if (parsedCanonical && parsedCanonical.protocol !== 'http:' && parsedCanonical.protocol !== 'https:') {
                    violations.push(`canonical URL "${canonicalHref}" must use http or https`);
                } else if (parsedCanonical && opts.expectedCanonical !== null) {
                    const expected = opts.expectedCanonical;
                    if (expected instanceof RegExp) {
                        expected.lastIndex = 0;
                        if (!expected.test(canonicalHref)) {
                            violations.push(`canonical URL "${canonicalHref}" did not match ${expected}`);
                        }
                    } else if (canonicalHref !== expected) {
                        violations.push(`canonical URL mismatch: expected "${expected}", got "${canonicalHref}"`);
                    }
                }
            }
        }

        // 5. Open Graph checks
        if (opts.openGraphProperties.length > 0) {
            const missingOg = opts.openGraphProperties.filter((prop) => !ogMap.has(prop));
            if (missingOg.length > 0) {
                violations.push(`missing Open Graph tag(s): ${missingOg.join(', ')}`);
            }
        }

        if (violations.length > 0) {
            this.#errorMessage = `SEO meta check failed: ${violations.join('; ')}.`;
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
