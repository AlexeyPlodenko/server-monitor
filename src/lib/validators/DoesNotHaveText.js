import AbstractValidator from './AbstractValidator.js';

export default class DoesNotHaveText extends AbstractValidator {
    #forbiddenTexts;
    #caseSensitive;
    #errorMessage = '';

    /**
     * @param {string|string[]} forbiddenText
     * @param {Object} [options={}]
     * @param {boolean} [options.caseSensitive=true]
     */
    constructor(forbiddenText, options = {}) {
        super();

        const list = Array.isArray(forbiddenText) ? forbiddenText : [forbiddenText];
        if (list.length === 0) {
            throw new Error('DoesNotHaveText requires a non-empty string or non-empty array of strings.');
        }

        for (const item of list) {
            if (typeof item !== 'string' || item.length === 0) {
                throw new Error('DoesNotHaveText requires only non-empty strings.');
            }
        }

        this.#forbiddenTexts = list;
        this.#caseSensitive = options.caseSensitive ?? true;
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
        const haystack = this.#caseSensitive ? text : text.toLowerCase();

        const matched = this.#forbiddenTexts.filter((entry) => {
            const needle = this.#caseSensitive ? entry : entry.toLowerCase();
            return haystack.includes(needle);
        });

        if (matched.length > 0) {
            this.#errorMessage = `Forbidden text found in response: ${matched.map((t) => `"${t}"`).join(', ')}.`;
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
