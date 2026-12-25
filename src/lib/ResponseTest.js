import {d, prettyPrintObject} from "./helpers.js";
import ValidationFailed from "./errors/ValidationFailed.js";

export default class ResponseTest {
    /**
     * @type {Test}
     */
    #test;

    /**
     * @type {Object}
     */
    #context;

    constructor(test, context = {}) {
        this.#test = test;
        this.#context = context;
    }

    /**
     * @throws {ValidationFailed}
     * @returns {Promise<{ deferred: boolean }>}
     */
    async execute$() {
        const options = {
            ...(this.#test.ip ? { ip: this.#test.ip } : {}),
            ...this.#test.options,
            ...this.#test.requestOptions,
        };
        const resp = new this.#test.request(this.#test.url, options);
        let deferred = false;

        try {
            for (const validator of this.#test.validators) {
                validator.setRequest(resp);
                if (typeof validator.setTestName === 'function') {
                    validator.setTestName(this.#test.name);
                }
                if (typeof validator.setTestUrl === 'function') {
                    validator.setTestUrl(this.#test.url);
                }
                if (this.#context.queueStore && typeof validator.setQueueStore === 'function') {
                    validator.setQueueStore(this.#context.queueStore);
                }
                if (this.#context.storage && typeof validator.setStorage === 'function') {
                    validator.setStorage(this.#context.storage);
                }

                if (!await validator.isValid$()) {
                    throw new ValidationFailed(
                        `Test "${this.#test.name}" failed for the URL "${this.#test.url}". ${await validator.errorMessage$()}`
                    );
                }

                if (typeof validator.isDeferred === 'function' && validator.isDeferred()) {
                    deferred = true;
                }
            }

            return { deferred };
        } finally {
            if (typeof resp.close === 'function') {
                resp.close();
            }
        }
    }
}
