import AbstractValidator from './AbstractValidator.js';

export default class MatchesRegex extends AbstractValidator {
    #patterns;
    #negate;
    #errorMessage = '';

    /**
     * @param {RegExp|RegExp[]} pattern
     * @param {Object} [options={}]
     * @param {boolean} [options.negate=false]
     */
    constructor(pattern, options = {}) {
        super();

        const list = Array.isArray(pattern) ? pattern : [pattern];
        if (list.length === 0) {
            throw new Error('MatchesRegex requires a RegExp or a non-empty array of RegExp instances.');
        }

        for (const item of list) {
            if (!(item instanceof RegExp)) {
                throw new Error('MatchesRegex requires only RegExp instances.');
            }
        }

        this.#patterns = list;
        this.#negate = options.negate ?? false;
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

        for (const regex of this.#patterns) {
            regex.lastIndex = 0;
            const matched = regex.test(text);

            if (!this.#negate && !matched) {
                this.#errorMessage = `Response body did not match pattern ${regex}.`;
                return false;
            }

            if (this.#negate && matched) {
                this.#errorMessage = `Response body matched forbidden pattern ${regex}.`;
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
