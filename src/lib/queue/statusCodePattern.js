export const DEFAULT_MAX_FAILURES = 5;
export const DEFAULT_DELAY_BETWEEN_REQUESTS_MS = 3000;
export const DEFAULT_MAX_ATTEMPTS = 2;

const EXACT_STATUS_RE = /^[1-5]\d\d$/;
const HUNDRED_WILDCARD_RE = /^[1-5]xx$/i;
const TEN_WILDCARD_RE = /^[1-5]\dx$/i;

/**
 * Normalizes an HTTP status code or wildcard pattern list.
 * Supported entries: integer 100-599, numeric string ('502'), or wildcard ('5xx', '50x').
 *
 * @param {number|string|Array<number|string>|null|undefined} value
 * @param {Object} [options]
 * @param {Array<number|string>|null} [options.defaultValue=[200]]
 * @param {string} [options.optionName='statusCodes']
 * @returns {Array<number|string>|null}
 */
export function normalizeStatusCodePatterns(value, { defaultValue = [200], optionName = 'statusCodes' } = {}) {
    if (value === undefined || value === null) {
        return Array.isArray(defaultValue) ? [...defaultValue] : defaultValue;
    }

    const rawList = Array.isArray(value) ? value : [value];
    if (rawList.length === 0) {
        throw new Error(`${optionName} must contain HTTP status codes (100-599) or wildcard patterns like "5xx" or "50x".`);
    }

    const normalized = rawList.map((entry) => {
        if (typeof entry === 'number') {
            if (Number.isInteger(entry) && entry >= 100 && entry <= 599) {
                return entry;
            }
            throw new Error(`${optionName} must contain HTTP status codes (100-599) or wildcard patterns like "5xx" or "50x".`);
        }

        if (typeof entry === 'string') {
            const trimmed = entry.trim();
            if (EXACT_STATUS_RE.test(trimmed)) {
                return Number(trimmed);
            }
            if (HUNDRED_WILDCARD_RE.test(trimmed) || TEN_WILDCARD_RE.test(trimmed)) {
                return trimmed.toLowerCase();
            }
        }

        throw new Error(`${optionName} must contain HTTP status codes (100-599) or wildcard patterns like "5xx" or "50x".`);
    });

    return [...new Set(normalized)];
}

/**
 * Checks whether an HTTP status code matches any normalized status code or wildcard pattern.
 *
 * @param {number|null|undefined} statusCode
 * @param {Array<number|string>} patterns
 * @returns {boolean}
 */
export function matchesStatusCode(statusCode, patterns) {
    if (!Number.isInteger(statusCode) || !Array.isArray(patterns)) {
        return false;
    }

    for (const pattern of patterns) {
        if (typeof pattern === 'number' && statusCode === pattern) {
            return true;
        }
        if (typeof pattern === 'string') {
            if (HUNDRED_WILDCARD_RE.test(pattern)) {
                if (Math.floor(statusCode / 100) === Number(pattern[0])) {
                    return true;
                }
            } else if (TEN_WILDCARD_RE.test(pattern)) {
                if (Math.floor(statusCode / 10) === Number(pattern.slice(0, 2))) {
                    return true;
                }
            }
        }
    }

    return false;
}

/**
 * @param {number|null|undefined} value
 * @returns {number|null}
 */
export function normalizeMaxFailures(value) {
    if (value === undefined) {
        return DEFAULT_MAX_FAILURES;
    }
    if (value === null || value === 0) {
        return null;
    }
    if (Number.isInteger(value) && value >= 1) {
        return value;
    }
    throw new Error('maxFailures must be a positive integer, 0, or null.');
}

/**
 * @param {number|undefined} value
 * @returns {number}
 */
export function normalizeDelayBetweenRequestsMs(value) {
    if (value === undefined) {
        return DEFAULT_DELAY_BETWEEN_REQUESTS_MS;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return value;
    }
    throw new Error('delayBetweenRequestsMs must be a finite number greater than or equal to 0.');
}

/**
 * @param {number|undefined} value
 * @returns {number}
 */
export function normalizeMaxAttempts(value) {
    if (value === undefined) {
        return DEFAULT_MAX_ATTEMPTS;
    }
    if (Number.isInteger(value) && value >= 1) {
        return value;
    }
    throw new Error('maxAttempts must be an integer greater than or equal to 1.');
}
