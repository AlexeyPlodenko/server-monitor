import { createHash } from 'node:crypto';
import AbstractValidator from './AbstractValidator.js';
import { stripHtmlComments } from '../htmlParser.js';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

/**
 * Ensures a RegExp includes the global flag (`g`) so `.replace()` strips all matches.
 *
 * @param {RegExp} regex
 * @returns {RegExp}
 */
function ensureGlobalFlag(regex) {
    return regex.global ? regex : new RegExp(regex.source, `${regex.flags}g`);
}

export default class HasUnchangedContent extends AbstractValidator {
    #options;
    #storage = null;
    #memoryStore = new Map();
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {string|null} [options.expectedHash=null] Expected 64-hex-char SHA-256 hash.
     * @param {string|null} [options.stateKey=null] Custom storage key for persisted baseline.
     * @param {boolean} [options.updateBaselineOnChange=false]
     * @param {boolean} [options.stripComments=false]
     * @param {boolean} [options.stripScripts=false]
     * @param {boolean} [options.collapseWhitespace=false]
     * @param {RegExp[]} [options.ignorePatterns=[]]
     * @param {RegExp|null} [options.extractPattern=null]
     * @param {{ getAppState$: Function, saveAppState$: Function }|null} [options.store=null]
     */
    constructor(options = {}) {
        super();

        const expectedHash = options.expectedHash !== undefined ? options.expectedHash : null;
        if (expectedHash !== null && (typeof expectedHash !== 'string' || !SHA256_HEX_RE.test(expectedHash.trim()))) {
            throw new Error('HasUnchangedContent option "expectedHash" must be a 64-character hexadecimal SHA-256 string.');
        }

        if (options.stateKey !== undefined && options.stateKey !== null && (typeof options.stateKey !== 'string' || !options.stateKey.trim())) {
            throw new Error('HasUnchangedContent option "stateKey" must be a non-empty string or null.');
        }

        const ignorePatterns = options.ignorePatterns !== undefined ? options.ignorePatterns : [];
        if (!Array.isArray(ignorePatterns)) {
            throw new Error('HasUnchangedContent option "ignorePatterns" must be an array of RegExp instances.');
        }
        for (const pattern of ignorePatterns) {
            if (!(pattern instanceof RegExp)) {
                throw new Error('HasUnchangedContent option "ignorePatterns" must contain only RegExp instances.');
            }
        }

        const extractPattern = options.extractPattern !== undefined ? options.extractPattern : null;
        if (extractPattern !== null && !(extractPattern instanceof RegExp)) {
            throw new Error('HasUnchangedContent option "extractPattern" must be a RegExp instance or null.');
        }

        const store = options.store !== undefined ? options.store : null;
        if (store !== null && (typeof store.getAppState$ !== 'function' || typeof store.saveAppState$ !== 'function')) {
            throw new Error('HasUnchangedContent option "store" must implement getAppState$() and saveAppState$().');
        }

        this.#options = {
            expectedHash: expectedHash ? expectedHash.trim().toLowerCase() : null,
            stateKey: options.stateKey ? options.stateKey.trim() : null,
            updateBaselineOnChange: options.updateBaselineOnChange ?? false,
            stripComments: options.stripComments ?? false,
            stripScripts: options.stripScripts ?? false,
            collapseWhitespace: options.collapseWhitespace ?? false,
            ignorePatterns: ignorePatterns.map(ensureGlobalFlag),
            extractPattern,
            store
        };
    }

    /**
     * Injected automatically by ResponseTest/Pinger when Storage is available.
     *
     * @param {{ getAppState$: Function, saveAppState$: Function }} storage
     * @returns {HasUnchangedContent}
     */
    setStorage(storage) {
        this.#storage = storage;
        return this;
    }

    /**
     * Applies configured normalizations (comment/script stripping, regex ignores, whitespace collapse).
     *
     * @param {string} text
     * @param {Object} [options={}]
     * @returns {string}
     */
    static normalizeContent(text, options = {}) {
        let output = typeof text === 'string' ? text : String(text ?? '');

        if (options.stripComments) {
            output = stripHtmlComments(output);
        }

        if (options.stripScripts) {
            output = output.replace(/<script(?:\s[^>]*)?>[\s\S]*?<\/script\s*>/gi, '');
        }

        if (Array.isArray(options.ignorePatterns)) {
            for (const pattern of options.ignorePatterns) {
                const globalRe = ensureGlobalFlag(pattern);
                globalRe.lastIndex = 0;
                output = output.replace(globalRe, '');
            }
        }

        if (options.collapseWhitespace) {
            output = output.replace(/\s+/g, ' ').trim();
        }

        return output;
    }

    /**
     * Computes lowercase hexadecimal SHA-256 hash of a UTF-8 string.
     *
     * @param {string} text
     * @returns {string}
     */
    static computeHash(text) {
        return createHash('sha256').update(text, 'utf8').digest('hex');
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
        const rawText = await this.getValue$();
        let targetText = rawText;

        if (this.#options.extractPattern) {
            this.#options.extractPattern.lastIndex = 0;
            const match = this.#options.extractPattern.exec(rawText);
            if (!match) {
                this.#errorMessage = `Content extraction pattern ${this.#options.extractPattern} did not match response body.`;
                return false;
            }
            targetText = match[1] !== undefined ? match[1] : match[0];
        }

        const normalized = HasUnchangedContent.normalizeContent(targetText, this.#options);
        const currentHash = HasUnchangedContent.computeHash(normalized);
        const currentBytes = Buffer.byteLength(normalized, 'utf8');

        if (this.#options.expectedHash !== null) {
            if (currentHash !== this.#options.expectedHash) {
                this.#errorMessage = `Content hash mismatch. Expected: ${this.#options.expectedHash.slice(0, 12)}…, got: ${currentHash.slice(0, 12)}… (${currentBytes} bytes).`;
                return false;
            }
            return true;
        }

        const activeStore = this.#options.store || this.#storage;
        const key = this.#options.stateKey
            || `content_hash:${this.getTestName() || this.getTestUrl() || 'default'}`;

        const baseline = activeStore
            ? await activeStore.getAppState$(key)
            : (this.#memoryStore.get(key) || null);

        const nextEntry = {
            hash: currentHash,
            byteLength: currentBytes,
            updatedAt: new Date().toISOString()
        };

        if (!baseline || !baseline.hash) {
            if (activeStore) {
                await activeStore.saveAppState$(key, nextEntry);
            } else {
                this.#memoryStore.set(key, nextEntry);
            }
            return true;
        }

        if (baseline.hash === currentHash) {
            return true;
        }

        if (this.#options.updateBaselineOnChange) {
            if (activeStore) {
                await activeStore.saveAppState$(key, nextEntry);
            } else {
                this.#memoryStore.set(key, nextEntry);
            }
        }

        const delta = currentBytes - (baseline.byteLength ?? currentBytes);
        const deltaStr = delta >= 0 ? `+${delta}` : String(delta);
        this.#errorMessage = `Content changed (baseline: ${baseline.hash.slice(0, 12)}… -> current: ${currentHash.slice(0, 12)}…, size delta: ${deltaStr} bytes).`;
        return false;
    }

    /**
     * @returns {Promise<string>}
     */
    async errorMessage$() {
        return this.#errorMessage;
    }
}
