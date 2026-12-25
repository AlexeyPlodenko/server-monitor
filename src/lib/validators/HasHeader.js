import AbstractValidator from './AbstractValidator.js';

/**
 * Looks up a header value case-insensitively and normalizes array values (e.g. Set-Cookie).
 *
 * @param {Object|null|undefined} headers
 * @param {string} headerName
 * @returns {string|null}
 */
export function getHeaderValue(headers, headerName) {
    if (!headers || typeof headers !== 'object') {
        return null;
    }

    const lower = headerName.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === lower && value !== undefined && value !== null) {
            return Array.isArray(value) ? value.join(', ') : String(value);
        }
    }

    return null;
}

/**
 * Normalizes a string or string array option into an array of non-empty strings (or null).
 *
 * @param {*} value
 * @param {string} name
 * @returns {string[]|null}
 */
function normalizeStringList(value, name) {
    if (value === undefined || value === null) {
        return null;
    }
    const list = Array.isArray(value) ? value : [value];
    if (list.length === 0) {
        throw new Error(`HasHeader option "${name}" must not be an empty array.`);
    }
    for (const item of list) {
        if (typeof item !== 'string' || item.length === 0) {
            throw new Error(`HasHeader option "${name}" must contain only non-empty strings.`);
        }
    }
    return list;
}

export default class HasHeader extends AbstractValidator {
    #headerName;
    #options;
    #errorMessage = '';

    /**
     * @param {string} headerName
     * @param {Object} [options={}]
     * @param {string|null} [options.equals=null]
     * @param {string|string[]|null} [options.includes=null]
     * @param {string|string[]|null} [options.excludes=null]
     * @param {RegExp|RegExp[]|null} [options.matches=null]
     * @param {boolean} [options.absent=false]
     * @param {boolean} [options.caseSensitive=false]
     * @param {boolean|null} [options.requirePresent=null]
     */
    constructor(headerName, options = {}) {
        super();

        if (typeof headerName !== 'string' || headerName.trim().length === 0) {
            throw new Error('HasHeader requires a non-empty header name.');
        }

        const absent = options.absent ?? false;
        const equals = options.equals !== undefined ? options.equals : null;
        if (equals !== null && typeof equals !== 'string') {
            throw new Error('HasHeader option "equals" must be a string or null.');
        }

        const includes = normalizeStringList(options.includes, 'includes');
        const excludes = normalizeStringList(options.excludes, 'excludes');

        let matches = null;
        if (options.matches !== undefined && options.matches !== null) {
            matches = Array.isArray(options.matches) ? options.matches : [options.matches];
            if (matches.length === 0) {
                throw new Error('HasHeader option "matches" must not be an empty array.');
            }
            for (const item of matches) {
                if (!(item instanceof RegExp)) {
                    throw new Error('HasHeader option "matches" must contain only RegExp instances.');
                }
            }
        }

        const requirePresent = options.requirePresent !== undefined ? options.requirePresent : null;
        if (requirePresent !== null && typeof requirePresent !== 'boolean') {
            throw new Error('HasHeader option "requirePresent" must be a boolean or null.');
        }
        if (absent && (equals !== null || includes !== null || excludes !== null || matches !== null || requirePresent === true)) {
            throw new Error('HasHeader option "absent: true" cannot be combined with value assertions or "requirePresent: true".');
        }

        this.#headerName = headerName.trim();
        this.#options = {
            equals,
            includes,
            excludes,
            matches,
            absent,
            caseSensitive: options.caseSensitive ?? false,
            requirePresent
        };
    }

    /**
     * @returns {Promise<string|null>}
     */
    async getValue$() {
        const headers = await this.getRequest().getResponseHeaders$();
        return getHeaderValue(headers, this.#headerName);
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const value = await this.getValue$();
        const { equals, includes, excludes, matches, absent, caseSensitive, requirePresent } = this.#options;

        if (absent) {
            if (value !== null) {
                this.#errorMessage = `Forbidden HTTP header "${this.#headerName}" is present (value: "${value}").`;
                return false;
            }
            return true;
        }

        const hasPositiveAssertion = equals !== null || includes !== null || matches !== null;
        const effectiveRequirePresent = requirePresent !== null
            ? requirePresent
            : !(excludes !== null && !hasPositiveAssertion);

        if (value === null) {
            if (!effectiveRequirePresent) {
                return true;
            }
            this.#errorMessage = `Missing HTTP header "${this.#headerName}".`;
            return false;
        }

        const actualNorm = caseSensitive ? value : value.toLowerCase();

        if (equals !== null) {
            const expectedNorm = caseSensitive ? equals : equals.toLowerCase();
            if (actualNorm !== expectedNorm) {
                this.#errorMessage = `Invalid HTTP header "${this.#headerName}". Expected: "${equals}". Got: "${value}".`;
                return false;
            }
        }

        if (includes) {
            for (const expected of includes) {
                const needle = caseSensitive ? expected : expected.toLowerCase();
                if (!actualNorm.includes(needle)) {
                    this.#errorMessage = `HTTP header "${this.#headerName}" missing "${expected}". Got: "${value}".`;
                    return false;
                }
            }
        }

        if (excludes) {
            for (const forbidden of excludes) {
                const needle = caseSensitive ? forbidden : forbidden.toLowerCase();
                if (actualNorm.includes(needle)) {
                    this.#errorMessage = `HTTP header "${this.#headerName}" contains forbidden value "${forbidden}". Got: "${value}".`;
                    return false;
                }
            }
        }

        if (matches) {
            for (const regex of matches) {
                regex.lastIndex = 0;
                if (!regex.test(value)) {
                    this.#errorMessage = `HTTP header "${this.#headerName}" did not match pattern ${regex}. Got: "${value}".`;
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
