import AbstractValidator from './AbstractValidator.js';

const VALID_ROOT_TYPES = new Set(['any', 'object', 'array']);

export default class IsValidJson extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {boolean} [options.allowEmpty=false]
     * @param {'any'|'object'|'array'} [options.rootType='any']
     */
    constructor(options = {}) {
        super();

        const rootType = options.rootType ?? 'any';
        if (!VALID_ROOT_TYPES.has(rootType)) {
            throw new Error(`IsValidJson option "rootType" must be one of "any", "object", "array", got "${rootType}".`);
        }

        this.#options = {
            allowEmpty: options.allowEmpty ?? false,
            rootType
        };
    }

    /**
     * Parses and validates JSON content.
     *
     * @param {string} jsonText
     * @param {Object} [options={}]
     * @param {boolean} [options.allowEmpty=false]
     * @param {'any'|'object'|'array'} [options.rootType='any']
     * @returns {{ valid: boolean, data?: *, error?: string }}
     */
    static parseJson(jsonText, options = {}) {
        if (typeof jsonText !== 'string') {
            return { valid: false, error: 'Invalid JSON response: content is not a string.' };
        }

        const allowEmpty = options.allowEmpty ?? false;
        const rootType = options.rootType ?? 'any';
        if (!VALID_ROOT_TYPES.has(rootType)) {
            throw new Error(`IsValidJson option "rootType" must be one of "any", "object", "array", got "${rootType}".`);
        }
        const trimmed = jsonText.trim();

        if (trimmed.length === 0) {
            if (allowEmpty) {
                return { valid: true, data: undefined };
            }
            return { valid: false, error: 'Invalid JSON response: body is empty.' };
        }

        let data;
        try {
            data = JSON.parse(trimmed);
        } catch (err) {
            return { valid: false, error: `Invalid JSON response: ${err.message}.` };
        }

        if (rootType === 'object' && (typeof data !== 'object' || data === null || Array.isArray(data))) {
            return { valid: false, error: 'Invalid JSON response: root value must be an object.' };
        }

        if (rootType === 'array' && !Array.isArray(data)) {
            return { valid: false, error: 'Invalid JSON response: root value must be an array.' };
        }

        return { valid: true, data };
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
        const result = IsValidJson.parseJson(text, this.#options);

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
