import util from 'node:util';
import AbstractValidator from './AbstractValidator.js';
import IsValidJson from './IsValidJson.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TYPES = new Set(['string', 'number', 'boolean', 'object', 'array', 'null']);

/**
 * Returns the JSON value type string matching `HasJsonPath`'s `type` option.
 *
 * @param {*} value
 * @returns {string}
 */
function getJsonType(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value;
}

/**
 * Formats a value concisely for validation error messages.
 *
 * @param {*} value
 * @returns {string}
 */
function formatValue(value) {
    if (typeof value === 'string') return JSON.stringify(value);
    if (value === undefined) return 'undefined';
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

export default class HasJsonPath extends AbstractValidator {
    #path;
    #segments;
    #options;
    #errorMessage = '';

    /**
     * Parses a dot/bracket JSON path (e.g. `$.data.items[0]["api-version"]`) into safe segments.
     *
     * @param {string} path
     * @returns {Array<string|number>}
     */
    static parsePath(path) {
        if (typeof path !== 'string' || path.trim().length === 0) {
            throw new Error('HasJsonPath requires a non-empty path string.');
        }

        let input = path.trim();
        if (input === '$') {
            return [];
        }
        if (input.startsWith('$.')) {
            input = input.slice(2);
            if (input.length === 0) {
                throw new Error(`Invalid JSON path "${path}".`);
            }
        } else if (input.startsWith('$[')) {
            input = input.slice(1);
        }

        const segments = [];
        let i = 0;
        const len = input.length;

        while (i < len) {
            if (input[i] === '.') {
                if (i === 0 || i === len - 1 || input[i + 1] === '.') {
                    throw new Error(`Invalid JSON path "${path}".`);
                }
                i++;
                continue;
            }

            if (input[i] === '[') {
                let cursor = i + 1;
                while (cursor < len && /\s/.test(input[cursor])) cursor++;

                if (cursor < len && (input[cursor] === '"' || input[cursor] === "'")) {
                    const quote = input[cursor++];
                    let key = '';
                    let closed = false;
                    while (cursor < len) {
                        const ch = input[cursor++];
                        if (ch === '\\' && cursor < len) {
                            key += input[cursor++];
                        } else if (ch === quote) {
                            closed = true;
                            break;
                        } else {
                            key += ch;
                        }
                    }
                    if (!closed) {
                        throw new Error(`Invalid JSON path "${path}": unclosed quoted key.`);
                    }
                    while (cursor < len && /\s/.test(input[cursor])) cursor++;
                    if (input[cursor] !== ']') {
                        throw new Error(`Invalid JSON path "${path}": expected "]" after quoted key.`);
                    }
                    if (FORBIDDEN_KEYS.has(key)) {
                        throw new Error(`Forbidden key "${key}" in JSON path "${path}".`);
                    }
                    segments.push(key);
                    i = cursor + 1;
                    continue;
                }

                const closeIdx = input.indexOf(']', i + 1);
                if (closeIdx === -1) {
                    throw new Error(`Invalid JSON path "${path}": unclosed bracket.`);
                }
                const raw = input.slice(i + 1, closeIdx).trim();
                if (/^\d+$/.test(raw)) {
                    segments.push(Number(raw));
                } else {
                    throw new Error(`Invalid bracket segment "[${raw}]" in JSON path "${path}".`);
                }
                i = closeIdx + 1;
                continue;
            }

            let end = i;
            while (end < len && input[end] !== '.' && input[end] !== '[') {
                end++;
            }
            const key = input.slice(i, end).trim();
            if (!key) {
                throw new Error(`Invalid JSON path "${path}".`);
            }
            if (FORBIDDEN_KEYS.has(key)) {
                throw new Error(`Forbidden key "${key}" in JSON path "${path}".`);
            }
            segments.push(key);
            i = end;
        }

        return segments;
    }

    /**
     * Safely resolves parsed path segments against a parsed JSON value.
     *
     * @param {*} data
     * @param {Array<string|number>} segments
     * @returns {{ found: boolean, value: * }}
     */
    static resolvePath(data, segments) {
        let current = data;

        for (const segment of segments) {
            if (current === null || current === undefined) {
                return { found: false, value: undefined };
            }

            if (segment === 'length' && (Array.isArray(current) || typeof current === 'string')) {
                current = current.length;
                continue;
            }

            if (typeof current !== 'object') {
                return { found: false, value: undefined };
            }

            if (typeof segment === 'number') {
                if (!Array.isArray(current) || segment < 0 || segment >= current.length) {
                    return { found: false, value: undefined };
                }
                current = current[segment];
                continue;
            }

            if (!Object.prototype.hasOwnProperty.call(current, segment)) {
                return { found: false, value: undefined };
            }
            current = current[segment];
        }

        return { found: true, value: current };
    }

    /**
     * @param {string} path
     * @param {Object} [options={}]
     * @param {*} [options.equals]
     * @param {*} [options.notEquals]
     * @param {'string'|'number'|'boolean'|'object'|'array'|'null'} [options.type]
     * @param {*|Array} [options.includes]
     * @param {RegExp} [options.matches]
     * @param {number} [options.min]
     * @param {number} [options.max]
     * @param {number} [options.minLength]
     * @param {number} [options.maxLength]
     * @param {Function} [options.predicate]
     */
    constructor(path, options = {}) {
        super();

        this.#path = path;
        this.#segments = HasJsonPath.parsePath(path);

        if (options.type !== undefined && !VALID_TYPES.has(options.type)) {
            throw new Error(`HasJsonPath option "type" must be one of ${[...VALID_TYPES].join(', ')}.`);
        }

        if (options.matches !== undefined && !(options.matches instanceof RegExp)) {
            throw new Error('HasJsonPath option "matches" must be a RegExp instance.');
        }

        if (options.min !== undefined && (typeof options.min !== 'number' || !Number.isFinite(options.min))) {
            throw new Error('HasJsonPath option "min" must be a finite number.');
        }

        if (options.max !== undefined && (typeof options.max !== 'number' || !Number.isFinite(options.max))) {
            throw new Error('HasJsonPath option "max" must be a finite number.');
        }

        if (options.min !== undefined && options.max !== undefined && options.min > options.max) {
            throw new Error('HasJsonPath option "min" cannot exceed "max".');
        }

        if (options.minLength !== undefined && (!Number.isInteger(options.minLength) || options.minLength < 0)) {
            throw new Error('HasJsonPath option "minLength" must be a non-negative integer.');
        }

        if (options.maxLength !== undefined && (!Number.isInteger(options.maxLength) || options.maxLength < 0)) {
            throw new Error('HasJsonPath option "maxLength" must be a non-negative integer.');
        }

        if (options.minLength !== undefined && options.maxLength !== undefined && options.minLength > options.maxLength) {
            throw new Error('HasJsonPath option "minLength" cannot exceed "maxLength".');
        }

        if (options.predicate !== undefined && typeof options.predicate !== 'function') {
            throw new Error('HasJsonPath option "predicate" must be a function.');
        }

        this.#options = {
            hasEquals: Object.prototype.hasOwnProperty.call(options, 'equals'),
            equals: options.equals,
            hasNotEquals: Object.prototype.hasOwnProperty.call(options, 'notEquals'),
            notEquals: options.notEquals,
            type: options.type,
            hasIncludes: Object.prototype.hasOwnProperty.call(options, 'includes'),
            includes: options.includes,
            matches: options.matches,
            min: options.min,
            max: options.max,
            minLength: options.minLength,
            maxLength: options.maxLength,
            predicate: options.predicate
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
        const text = await this.getValue$();
        const parsed = IsValidJson.parseJson(text);

        if (!parsed.valid) {
            this.#errorMessage = parsed.error;
            return false;
        }

        const { found, value } = HasJsonPath.resolvePath(parsed.data, this.#segments);
        if (!found) {
            this.#errorMessage = `JSON path "${this.#path}" was not found.`;
            return false;
        }

        const opts = this.#options;

        if (opts.type !== undefined) {
            const actualType = getJsonType(value);
            if (actualType !== opts.type) {
                this.#errorMessage = `JSON path "${this.#path}" expected type "${opts.type}", got "${actualType}".`;
                return false;
            }
        }

        if (opts.hasEquals && !util.isDeepStrictEqual(value, opts.equals)) {
            this.#errorMessage = `JSON path "${this.#path}" expected ${formatValue(opts.equals)}, got ${formatValue(value)}.`;
            return false;
        }

        if (opts.hasNotEquals && util.isDeepStrictEqual(value, opts.notEquals)) {
            this.#errorMessage = `JSON path "${this.#path}" must not equal ${formatValue(opts.notEquals)}.`;
            return false;
        }

        if (opts.hasIncludes) {
            const expectedList = Array.isArray(opts.includes) ? opts.includes : [opts.includes];
            if (typeof value === 'string') {
                for (const item of expectedList) {
                    if (!value.includes(String(item))) {
                        this.#errorMessage = `JSON path "${this.#path}" missing substring ${formatValue(item)}. Got: ${formatValue(value)}.`;
                        return false;
                    }
                }
            } else if (Array.isArray(value)) {
                for (const item of expectedList) {
                    const exists = value.some((el) => util.isDeepStrictEqual(el, item));
                    if (!exists) {
                        this.#errorMessage = `JSON path "${this.#path}" missing element ${formatValue(item)}. Got: ${formatValue(value)}.`;
                        return false;
                    }
                }
            } else {
                this.#errorMessage = `JSON path "${this.#path}" cannot evaluate "includes" on type "${getJsonType(value)}".`;
                return false;
            }
        }

        if (opts.matches !== undefined) {
            if (typeof value !== 'string') {
                this.#errorMessage = `JSON path "${this.#path}" expected string for "matches", got "${getJsonType(value)}".`;
                return false;
            }
            opts.matches.lastIndex = 0;
            if (!opts.matches.test(value)) {
                this.#errorMessage = `JSON path "${this.#path}" value ${formatValue(value)} did not match ${opts.matches}.`;
                return false;
            }
        }

        if (opts.min !== undefined) {
            if (typeof value !== 'number' || Number.isNaN(value) || value < opts.min) {
                this.#errorMessage = `JSON path "${this.#path}" expected value >= ${opts.min}, got ${formatValue(value)}.`;
                return false;
            }
        }

        if (opts.max !== undefined) {
            if (typeof value !== 'number' || Number.isNaN(value) || value > opts.max) {
                this.#errorMessage = `JSON path "${this.#path}" expected value <= ${opts.max}, got ${formatValue(value)}.`;
                return false;
            }
        }

        if (opts.minLength !== undefined || opts.maxLength !== undefined) {
            if (typeof value !== 'string' && !Array.isArray(value)) {
                this.#errorMessage = `JSON path "${this.#path}" expected string or array for length check, got "${getJsonType(value)}".`;
                return false;
            }
            if (opts.minLength !== undefined && value.length < opts.minLength) {
                this.#errorMessage = `JSON path "${this.#path}" expected length >= ${opts.minLength}, got ${value.length}.`;
                return false;
            }
            if (opts.maxLength !== undefined && value.length > opts.maxLength) {
                this.#errorMessage = `JSON path "${this.#path}" expected length <= ${opts.maxLength}, got ${value.length}.`;
                return false;
            }
        }

        if (opts.predicate !== undefined && !opts.predicate(value)) {
            this.#errorMessage = `JSON path "${this.#path}" failed predicate check (value: ${formatValue(value)}).`;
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
