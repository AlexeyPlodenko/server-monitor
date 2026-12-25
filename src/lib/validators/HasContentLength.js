import AbstractValidator from './AbstractValidator.js';
import { getHeaderValue } from './HasHeader.js';

export default class HasContentLength extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {number} [options.minBytes]
     * @param {number} [options.maxBytes]
     * @param {boolean} [options.useHeaderOnly=false]
     */
    constructor(options = {}) {
        super();

        const minBytes = options.minBytes !== undefined ? options.minBytes : null;
        const maxBytes = options.maxBytes !== undefined ? options.maxBytes : null;

        if (minBytes === null && maxBytes === null) {
            throw new Error('HasContentLength requires at least one of "minBytes" or "maxBytes".');
        }

        if (minBytes !== null && (!Number.isInteger(minBytes) || minBytes < 0)) {
            throw new Error('HasContentLength option "minBytes" must be a non-negative integer.');
        }

        if (maxBytes !== null && (!Number.isInteger(maxBytes) || maxBytes < 0)) {
            throw new Error('HasContentLength option "maxBytes" must be a non-negative integer.');
        }

        if (minBytes !== null && maxBytes !== null && minBytes > maxBytes) {
            throw new Error('HasContentLength option "minBytes" cannot exceed "maxBytes".');
        }

        this.#options = {
            minBytes,
            maxBytes,
            useHeaderOnly: options.useHeaderOnly ?? false
        };
    }

    /**
     * @returns {Promise<number|null>}
     */
    async getValue$() {
        const request = this.getRequest();

        if (this.#options.useHeaderOnly) {
            const headers = await request.getResponseHeaders$();
            const raw = getHeaderValue(headers, 'content-length');
            if (raw === null) {
                return null;
            }
            const trimmed = raw.trim();
            if (!/^\d+$/.test(trimmed)) {
                return Number.NaN;
            }
            return Number(trimmed);
        }

        if (typeof request.getResponseByteLength$ === 'function') {
            return request.getResponseByteLength$();
        }

        const text = await request.getResponseText$();
        return Buffer.byteLength(text, 'utf8');
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const size = await this.getValue$();

        if (size === null) {
            this.#errorMessage = 'Missing Content-Length response header.';
            return false;
        }

        if (!Number.isFinite(size)) {
            this.#errorMessage = 'Invalid Content-Length response header value.';
            return false;
        }

        if (this.#options.minBytes !== null && size < this.#options.minBytes) {
            this.#errorMessage = `Response size ${size} byte(s) is below minimum ${this.#options.minBytes} byte(s).`;
            return false;
        }

        if (this.#options.maxBytes !== null && size > this.#options.maxBytes) {
            this.#errorMessage = `Response size ${size} byte(s) exceeds maximum ${this.#options.maxBytes} byte(s).`;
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
