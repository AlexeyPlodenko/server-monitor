import AbstractValidator from "./AbstractValidator.js";
import { matchesStatusCode, normalizeStatusCodePatterns } from "../queue/statusCodePattern.js";

export default class IsStatusCode extends AbstractValidator {
    /**
     * @type {Array<number|string>}
     */
    expectedStatusCode;

    /**
     * @param {number|string|Array<number|string>} expectedStatusCode
     */
    constructor(expectedStatusCode) {
        super();

        const normalized = normalizeStatusCodePatterns(expectedStatusCode, {
            defaultValue: null,
            optionName: 'expectedStatusCode'
        });

        if (!normalized) {
            throw new Error('expectedStatusCode must contain HTTP status codes (100-599) or wildcard patterns like "2xx" or "20x".');
        }

        this.expectedStatusCode = normalized;
    }

    /**
     * @returns {Promise<number>}
     */
    async getValue$() {
        return this.getRequest().getResponseStatusCode$();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        const statusCode = await this.getValue$();
        return matchesStatusCode(statusCode, this.expectedStatusCode);
    }

    async errorMessage$() {
        const statusCode = await this.getValue$();
        return `Invalid HTTP response status code. Expected: ${this.expectedStatusCode.join(', ')}. Got: ${statusCode}.`;
    }
}
