import AbstractValidator from './AbstractValidator.js';
import { SUPPORTED_RECORD_TYPES } from '../requests/JsDns.js';
import { normalizeHost } from '../helpers.js';

const SUPPORTED_SET = new Set(SUPPORTED_RECORD_TYPES);

/**
 * Validates that an optional count option is a non-negative integer.
 *
 * @param {*} value
 * @param {string} name
 * @returns {number|null}
 */
function validateOptionalCount(value, name) {
    if (value === undefined || value === null) {
        return null;
    }
    if (!Number.isInteger(value) || value < 0) {
        throw new Error(`HasDnsRecord option "${name}" must be a non-negative integer.`);
    }
    return value;
}

/**
 * Normalizes a single/array option into an array (or null when omitted).
 *
 * @param {*} value
 * @returns {Array|null}
 */
function toArrayOrNull(value) {
    if (value === undefined || value === null) {
        return null;
    }
    return Array.isArray(value) ? value : [value];
}

export default class HasDnsRecord extends AbstractValidator {
    #recordType;
    #options;
    #errorMessage = '';

    /**
     * @param {string} recordType
     * @param {Object} [options={}]
     * @param {string|null} [options.hostname=null]
     * @param {*|Array} [options.includes=null]
     * @param {*|Array} [options.excludes=null]
     * @param {Array|null} [options.exact=null]
     * @param {RegExp|RegExp[]|null} [options.matches=null]
     * @param {number|null} [options.minCount=null]
     * @param {number|null} [options.maxCount=null]
     * @param {boolean} [options.allowEmpty=false]
     */
    constructor(recordType, options = {}) {
        super();

        if (typeof recordType !== 'string') {
            throw new Error(`Unsupported DNS record type "${recordType}".`);
        }

        const normalizedType = recordType.trim().toUpperCase();
        if (!SUPPORTED_SET.has(normalizedType)) {
            throw new Error(`Unsupported DNS record type "${recordType}". Supported: ${SUPPORTED_RECORD_TYPES.join(', ')}.`);
        }

        if (options.exact !== undefined && options.exact !== null && !Array.isArray(options.exact)) {
            throw new Error('HasDnsRecord option "exact" must be an array.');
        }

        const matches = toArrayOrNull(options.matches);
        if (matches) {
            for (const pattern of matches) {
                if (!(pattern instanceof RegExp)) {
                    throw new Error('HasDnsRecord option "matches" must contain only RegExp instances.');
                }
            }
        }

        const minCount = validateOptionalCount(options.minCount, 'minCount');
        const maxCount = validateOptionalCount(options.maxCount, 'maxCount');
        if (minCount !== null && maxCount !== null && minCount > maxCount) {
            throw new Error('HasDnsRecord option "minCount" cannot exceed "maxCount".');
        }

        if (options.hostname !== undefined && options.hostname !== null && typeof options.hostname !== 'string') {
            throw new Error('HasDnsRecord option "hostname" must be a string or null.');
        }

        this.#recordType = normalizedType;
        this.#options = {
            hostname: options.hostname ?? null,
            includes: toArrayOrNull(options.includes),
            excludes: toArrayOrNull(options.excludes),
            exact: options.exact ?? null,
            matches,
            minCount,
            maxCount,
            allowEmpty: options.allowEmpty ?? false
        };
    }

    /**
     * Converts a raw DNS record returned by node:dns/promises into a canonical string.
     *
     * @param {string} recordType
     * @param {*} record
     * @returns {string}
     */
    static formatRecord(recordType, record) {
        switch (recordType) {
            case 'TXT':
                return Array.isArray(record) ? record.join('') : String(record);
            case 'MX':
                return `${record.priority} ${normalizeHost(record.exchange)}`;
            case 'CAA': {
                const tag = ['issue', 'issuewild', 'iodef', 'contactemail', 'contactphone']
                    .find((key) => record[key] !== undefined);
                if (tag) {
                    return `${record.critical ?? 0} ${tag} "${String(record[tag]).trim()}"`;
                }
                return `${record.critical ?? 0}`;
            }
            case 'SRV':
                return `${record.priority} ${record.weight} ${record.port} ${normalizeHost(record.name)}`;
            case 'SOA':
                return `${normalizeHost(record.nsname)} ${normalizeHost(record.hostmaster)} ${record.serial}`;
            default:
                return normalizeHost(record);
        }
    }

    /**
     * Checks whether a single resolved record satisfies an `includes` or `excludes` expectation.
     *
     * @param {string} recordType
     * @param {*} record
     * @param {*} expected
     * @returns {boolean}
     */
    static matchesExpectation(recordType, record, expected) {
        const formatted = HasDnsRecord.formatRecord(recordType, record);

        if (recordType === 'TXT') {
            const needle = Array.isArray(expected) ? expected.join('') : String(expected);
            return formatted.includes(needle);
        }

        if (recordType === 'MX') {
            if (typeof expected === 'string') {
                const norm = normalizeHost(expected).replace(/\s+/g, ' ');
                return normalizeHost(record.exchange) === norm || formatted === norm;
            }
            if (expected && typeof expected === 'object') {
                const keys = Object.keys(expected);
                if (keys.length === 0) return false;
                if (expected.exchange !== undefined && normalizeHost(record.exchange) !== normalizeHost(expected.exchange)) {
                    return false;
                }
                if (expected.priority !== undefined && record.priority !== expected.priority) {
                    return false;
                }
                return true;
            }
            return false;
        }

        if (recordType === 'CAA') {
            if (typeof expected === 'string') {
                const norm = expected.trim().toLowerCase();
                const valueMatch = ['issue', 'issuewild', 'iodef', 'contactemail', 'contactphone']
                    .some((key) => record[key] !== undefined && String(record[key]).trim().toLowerCase() === norm);
                return valueMatch || formatted.toLowerCase() === norm;
            }
            if (expected && typeof expected === 'object') {
                const keys = Object.keys(expected);
                if (keys.length === 0) return false;
                for (const [key, val] of Object.entries(expected)) {
                    if (key === 'critical') {
                        if (record.critical !== val) return false;
                    } else if (String(record[key] ?? '').trim().toLowerCase() !== String(val).trim().toLowerCase()) {
                        return false;
                    }
                }
                return true;
            }
            return false;
        }

        if (recordType === 'SRV') {
            if (typeof expected === 'string') {
                const norm = normalizeHost(expected).replace(/\s+/g, ' ');
                return normalizeHost(record.name) === norm || formatted === norm;
            }
            if (expected && typeof expected === 'object') {
                const keys = Object.keys(expected);
                if (keys.length === 0) return false;
                if (expected.name !== undefined && normalizeHost(record.name) !== normalizeHost(expected.name)) {
                    return false;
                }
                for (const field of ['priority', 'weight', 'port']) {
                    if (expected[field] !== undefined && record[field] !== expected[field]) {
                        return false;
                    }
                }
                return true;
            }
            return false;
        }

        if (recordType === 'SOA') {
            if (typeof expected === 'string') {
                const norm = normalizeHost(expected).replace(/\s+/g, ' ');
                return normalizeHost(record.nsname) === norm || formatted === norm;
            }
            if (expected && typeof expected === 'object') {
                const keys = Object.keys(expected);
                if (keys.length === 0) return false;
                for (const [key, val] of Object.entries(expected)) {
                    if (key === 'nsname' || key === 'hostmaster') {
                        if (normalizeHost(record[key]) !== normalizeHost(val)) return false;
                    } else if (record[key] !== val) {
                        return false;
                    }
                }
                return true;
            }
            return false;
        }

        // A, AAAA, CNAME, NS, PTR: strict exact normalized equality (never substring match on IPs)
        return formatted === normalizeHost(expected);
    }

    /**
     * Formats an expected item cleanly for error messages.
     *
     * @param {*} item
     * @returns {string}
     */
    static #formatExpected(item) {
        if (typeof item === 'string') return item;
        if (Array.isArray(item)) return item.join('');
        return JSON.stringify(item);
    }

    /**
     * @returns {Promise<Array>}
     */
    async getValue$() {
        const request = this.getRequest();
        if (!request || typeof request.resolve$ !== 'function') {
            return [];
        }
        const result = await request.resolve$(this.#recordType, this.#options.hostname);
        return result.records;
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const request = this.getRequest();

        if (!request || typeof request.resolve$ !== 'function') {
            this.#errorMessage = 'Request driver does not support DNS resolution (missing resolve$()).';
            return false;
        }

        const { hostname, records, errorCode } = await request.resolve$(this.#recordType, this.#options.hostname);
        const formattedActual = records.map((rec) => HasDnsRecord.formatRecord(this.#recordType, rec));

        const { includes, excludes, exact, matches, minCount, maxCount, allowEmpty } = this.#options;
        const emptyExplicitlyAllowed = allowEmpty
            || (exact !== null && exact.length === 0)
            || maxCount === 0
            || minCount === 0
            || excludes !== null;
        const emptyForbidden = (includes && includes.length > 0)
            || (matches && matches.length > 0)
            || (minCount !== null && minCount > 0)
            || (exact !== null && exact.length > 0);

        if (records.length === 0) {
            if (emptyExplicitlyAllowed && !emptyForbidden) {
                return true;
            }
            const codeHint = errorCode ? ` (${errorCode})` : '';
            this.#errorMessage = `No ${this.#recordType} DNS records found for "${hostname}"${codeHint}.`;
            return false;
        }

        const implicitMinCount = (exact === null && excludes === null && maxCount === null && !allowEmpty) ? 1 : null;
        const effectiveMinCount = minCount !== null ? minCount : implicitMinCount;
        if (effectiveMinCount !== null && records.length < effectiveMinCount) {
            this.#errorMessage = `Expected at least ${effectiveMinCount} ${this.#recordType} record(s) for "${hostname}", got ${records.length}: [${formattedActual.join(', ')}].`;
            return false;
        }

        if (maxCount !== null && records.length > maxCount) {
            this.#errorMessage = `Expected at most ${maxCount} ${this.#recordType} record(s) for "${hostname}", got ${records.length}: [${formattedActual.join(', ')}].`;
            return false;
        }

        if (exact !== null) {
            const isStructuredType = ['MX', 'CAA', 'SRV', 'SOA'].includes(this.#recordType);
            const remainingActual = records.map((rec, idx) => ({
                rec,
                formatted: formattedActual[idx]
            }));
            const missing = [];

            for (const expected of exact) {
                const matchIdx = remainingActual.findIndex(({ rec, formatted }) => {
                    if (isStructuredType) {
                        return HasDnsRecord.matchesExpectation(this.#recordType, rec, expected);
                    }
                    if (this.#recordType === 'TXT') {
                        const expectedStr = Array.isArray(expected) ? expected.join('') : String(expected);
                        return formatted === expectedStr;
                    }
                    return formatted === normalizeHost(expected);
                });

                if (matchIdx === -1) {
                    missing.push(HasDnsRecord.#formatExpected(expected));
                } else {
                    remainingActual.splice(matchIdx, 1);
                }
            }

            if (missing.length > 0 || remainingActual.length > 0) {
                const details = [];
                if (missing.length > 0) {
                    details.push(`missing: [${missing.join(', ')}]`);
                }
                if (remainingActual.length > 0) {
                    details.push(`unexpected: [${remainingActual.map((item) => item.formatted).join(', ')}]`);
                }
                this.#errorMessage = `${this.#recordType} DNS records mismatch for "${hostname}" (${details.join('; ')}). Got: [${formattedActual.join(', ')}].`;
                return false;
            }
        }

        if (includes) {
            for (const expected of includes) {
                const found = records.some((rec) => HasDnsRecord.matchesExpectation(this.#recordType, rec, expected));
                if (!found) {
                    this.#errorMessage = `Missing expected ${this.#recordType} record ${HasDnsRecord.#formatExpected(expected)} for "${hostname}". Got: [${formattedActual.join(', ')}].`;
                    return false;
                }
            }
        }

        if (excludes) {
            for (const forbidden of excludes) {
                const found = records.some((rec) => HasDnsRecord.matchesExpectation(this.#recordType, rec, forbidden));
                if (found) {
                    this.#errorMessage = `Forbidden ${this.#recordType} record ${HasDnsRecord.#formatExpected(forbidden)} found for "${hostname}". Got: [${formattedActual.join(', ')}].`;
                    return false;
                }
            }
        }

        if (matches) {
            for (const regex of matches) {
                const found = formattedActual.some((value) => {
                    regex.lastIndex = 0;
                    return regex.test(value);
                });
                if (!found) {
                    this.#errorMessage = `No ${this.#recordType} record for "${hostname}" matched ${regex}. Got: [${formattedActual.join(', ')}].`;
                    return false;
                }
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
