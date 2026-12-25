import AbstractValidator from './AbstractValidator.js';
import { looksLikeHtml } from '../htmlParser.js';

const VALID_RELATIONSHIPS = new Set(['DIRECT', 'RESELLER']);
const VALID_VARIABLES = new Set([
    'CONTACT',
    'SUBDOMAIN',
    'OWNERDOMAIN',
    'MANAGERDOMAIN',
    'INVENTORYPARTNERDOMAIN'
]);
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]{2,})$/i;

/**
 * Normalizes an expected entry (string or object) into a comparable record object.
 *
 * @param {string|Object} entry
 * @returns {{ domain: string, publisherId: string, relationship: string|null, certAuthorityId: string|null }}
 */
function normalizeExpectedEntry(entry) {
    if (typeof entry === 'string') {
        const parts = entry.split(',').map((p) => p.trim());
        if (parts.length < 3 || parts.length > 4) {
            throw new Error(`Invalid ads.txt expectedEntries string "${entry}". Expected "domain, publisherId, DIRECT|RESELLER[, certId]".`);
        }
        if (!parts[0] || !parts[1]) {
            throw new Error(`Invalid ads.txt expectedEntries string "${entry}": domain and publisherId must be non-empty.`);
        }
        const relationship = parts[2].toUpperCase();
        if (!VALID_RELATIONSHIPS.has(relationship)) {
            throw new Error(`Invalid ads.txt relationship "${parts[2]}" in expectedEntries "${entry}".`);
        }
        return {
            domain: parts[0].toLowerCase(),
            publisherId: parts[1],
            relationship,
            certAuthorityId: parts[3] || null
        };
    }

    if (entry && typeof entry === 'object') {
        if (typeof entry.domain !== 'string' || !entry.domain.trim()) {
            throw new Error('ads.txt expectedEntries object requires a non-empty "domain" string.');
        }
        if (typeof entry.publisherId !== 'string' || !entry.publisherId.trim()) {
            throw new Error('ads.txt expectedEntries object requires a non-empty "publisherId" string.');
        }
        const relationship = entry.relationship !== undefined ? String(entry.relationship).trim().toUpperCase() : null;
        if (relationship !== null && !VALID_RELATIONSHIPS.has(relationship)) {
            throw new Error(`Invalid ads.txt relationship "${entry.relationship}" in expectedEntries object.`);
        }
        return {
            domain: entry.domain.trim().toLowerCase(),
            publisherId: entry.publisherId.trim(),
            relationship,
            certAuthorityId: entry.certAuthorityId !== undefined && entry.certAuthorityId !== null
                ? String(entry.certAuthorityId).trim()
                : null
        };
    }

    throw new Error('ads.txt expectedEntries items must be strings or objects.');
}

export default class IsValidAdsTxt extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {boolean} [options.allowEmpty=false]
     * @param {boolean} [options.requireRecord]
     * @param {Array<string|Object>|null} [options.expectedEntries=null]
     */
    constructor(options = {}) {
        super();

        const allowEmpty = options.allowEmpty ?? false;
        const requireRecord = options.requireRecord !== undefined ? options.requireRecord : !allowEmpty;

        let expectedEntries = null;
        if (options.expectedEntries !== undefined && options.expectedEntries !== null) {
            if (!Array.isArray(options.expectedEntries)) {
                throw new Error('IsValidAdsTxt option "expectedEntries" must be an array.');
            }
            expectedEntries = options.expectedEntries.map(normalizeExpectedEntry);
        }

        this.#options = {
            allowEmpty,
            requireRecord,
            expectedEntries
        };
    }

    /**
     * Parses and validates IAB Tech Lab ads.txt / app-ads.txt content.
     *
     * @param {string} text
     * @param {Object} [options={}]
     * @param {boolean} [options.allowEmpty=false]
     * @param {boolean} [options.requireRecord]
     * @param {Array<{domain: string, publisherId: string, relationship: string|null, certAuthorityId: string|null}>|null} [options.expectedEntries=null]
     * @returns {{ valid: boolean, records?: Array, variables?: Record<string, string[]>, error?: string }}
     */
    static parseAdsTxt(text, options = {}) {
        if (typeof text !== 'string') {
            return { valid: false, error: 'ads.txt content is not a string.' };
        }

        const allowEmpty = options.allowEmpty ?? false;
        const requireRecord = options.requireRecord !== undefined ? options.requireRecord : !allowEmpty;
        const expectedEntries = options.expectedEntries ?? null;
        const trimmed = text.trim();

        if (trimmed.length === 0) {
            if (allowEmpty) {
                return { valid: true, records: [], variables: {} };
            }
            return { valid: false, error: 'ads.txt content is empty.' };
        }

        if (looksLikeHtml(trimmed)) {
            return { valid: false, error: 'Invalid ads.txt: content appears to be HTML rather than plain text.' };
        }

        const records = [];
        const variables = {};
        const lines = text.split(/\r?\n/);

        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            const commentIdx = line.indexOf('#');
            if (commentIdx !== -1) {
                line = line.slice(0, commentIdx);
            }
            line = line.trim();
            if (line.length === 0) continue;

            // Variable declaration: KEY=VALUE (with no commas before '=')
            const eqIdx = line.indexOf('=');
            const commaIdx = line.indexOf(',');
            if (eqIdx !== -1 && (commaIdx === -1 || eqIdx < commaIdx)) {
                const key = line.slice(0, eqIdx).trim().toUpperCase();
                const value = line.slice(eqIdx + 1).trim();
                if (!VALID_VARIABLES.has(key)) {
                    return { valid: false, error: `Invalid ads.txt: unknown variable "${key}" on line ${i + 1}.` };
                }
                if (!value) {
                    return { valid: false, error: `Invalid ads.txt: empty value for variable "${key}" on line ${i + 1}.` };
                }
                if (!variables[key]) variables[key] = [];
                variables[key].push(value);
                continue;
            }

            // Data record: domain, publisher_id, DIRECT|RESELLER[, cert_authority_id]
            const parts = line.split(',').map((p) => p.trim());
            if (parts.length < 3 || parts.length > 4) {
                return { valid: false, error: `Invalid ads.txt: line ${i + 1} "${line}" must have 3 or 4 comma-separated fields.` };
            }

            const [rawDomain, publisherId, rawRelationship, certAuthorityId = null] = parts;
            if (!DOMAIN_RE.test(rawDomain)) {
                return { valid: false, error: `Invalid ads.txt: line ${i + 1} has invalid domain "${rawDomain}".` };
            }
            if (!publisherId) {
                return { valid: false, error: `Invalid ads.txt: line ${i + 1} missing publisher account ID.` };
            }

            const relationship = rawRelationship.toUpperCase();
            if (!VALID_RELATIONSHIPS.has(relationship)) {
                return { valid: false, error: `Invalid ads.txt: line ${i + 1} relationship "${rawRelationship}" must be DIRECT or RESELLER.` };
            }
            if (parts.length === 4 && !certAuthorityId) {
                return { valid: false, error: `Invalid ads.txt: line ${i + 1} has empty certification authority ID.` };
            }

            records.push({
                domain: rawDomain.toLowerCase(),
                publisherId,
                relationship,
                certAuthorityId: certAuthorityId || null
            });
        }

        if (requireRecord && records.length === 0) {
            return { valid: false, error: 'Invalid ads.txt: no valid seller records found.' };
        }

        if (expectedEntries && expectedEntries.length > 0) {
            for (const expected of expectedEntries) {
                const found = records.some((rec) =>
                    rec.domain === expected.domain
                    && rec.publisherId === expected.publisherId
                    && (expected.relationship === null || rec.relationship === expected.relationship)
                    && (expected.certAuthorityId === null || (rec.certAuthorityId !== null && rec.certAuthorityId.toLowerCase() === expected.certAuthorityId.toLowerCase()))
                );
                if (!found) {
                    const desc = [expected.domain, expected.publisherId, expected.relationship, expected.certAuthorityId]
                        .filter(Boolean)
                        .join(', ');
                    return { valid: false, error: `Invalid ads.txt: missing expected entry "${desc}".` };
                }
            }
        }

        return { valid: true, records, variables };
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
        const text = await this.getValue$();
        const result = IsValidAdsTxt.parseAdsTxt(text, this.#options);

        if (!result.valid) {
            this.#errorMessage = result.error;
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
