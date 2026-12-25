import AbstractValidator from './AbstractValidator.js';
import { normalizeDomainStatus, normalizeHost, resolveNowMs } from '../helpers.js';

const MS_PER_DAY = 86400000;

const DEFAULT_FORBIDDEN_STATUSES = [
    'pending delete',
    'redemption period',
    'client hold',
    'server hold',
    'inactive',
    'free'
];

/**
 * Normalizes an optional string or string array option.
 *
 * @param {*} value
 * @param {string} name
 * @returns {string[]|null}
 */
function normalizeOptionalStringArray(value, name) {
    if (value === undefined || value === null) {
        return null;
    }
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) {
        if (typeof item !== 'string' || item.trim().length === 0) {
            throw new Error(`HasValidDomain option "${name}" must contain only non-empty strings.`);
        }
    }
    return list;
}

export default class HasValidDomain extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {number} [options.minDaysRemaining=30]
     * @param {boolean} [options.requireExpirationDate=true]
     * @param {string|string[]|null} [options.allowedStatuses=null]
     * @param {string|string[]} [options.forbiddenStatuses]
     * @param {string|string[]|null} [options.expectedNameservers=null]
     * @param {Function|Date|number} [options.now]
     */
    constructor(options = {}) {
        super();

        const minDaysRemaining = options.minDaysRemaining !== undefined ? options.minDaysRemaining : 30;
        if (typeof minDaysRemaining !== 'number' || !Number.isFinite(minDaysRemaining) || minDaysRemaining < 0) {
            throw new Error('HasValidDomain option "minDaysRemaining" must be a non-negative finite number.');
        }

        const allowedStatuses = normalizeOptionalStringArray(options.allowedStatuses, 'allowedStatuses');
        const forbiddenStatusesRaw = options.forbiddenStatuses !== undefined
            ? normalizeOptionalStringArray(options.forbiddenStatuses, 'forbiddenStatuses')
            : DEFAULT_FORBIDDEN_STATUSES;
        const expectedNameservers = normalizeOptionalStringArray(options.expectedNameservers, 'expectedNameservers');

        this.#options = {
            minDaysRemaining,
            requireExpirationDate: options.requireExpirationDate ?? true,
            allowedStatuses: allowedStatuses ? allowedStatuses.map(normalizeDomainStatus) : null,
            forbiddenStatuses: (forbiddenStatusesRaw || []).map(normalizeDomainStatus),
            expectedNameservers: expectedNameservers ? expectedNameservers.map(normalizeHost) : null,
            now: options.now !== undefined ? options.now : () => Date.now()
        };
    }

    /**
     * @returns {Promise<Object|null>}
     */
    async getValue$() {
        const request = this.getRequest();
        if (!request || typeof request.getDomainInfo$ !== 'function') {
            return null;
        }
        return request.getDomainInfo$();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const request = this.getRequest();

        if (!request || typeof request.getDomainInfo$ !== 'function') {
            this.#errorMessage = 'Request driver does not support domain inspection (missing getDomainInfo$()).';
            return false;
        }

        const info = await request.getDomainInfo$();
        if (!info || typeof info !== 'object') {
            this.#errorMessage = 'No domain registration information available.';
            return false;
        }

        const domainLabel = info.domain || 'domain';
        const actualStatuses = Array.isArray(info.statuses) ? info.statuses : [];
        const normalizedActualStatuses = actualStatuses.map(normalizeDomainStatus);

        if (this.#options.forbiddenStatuses.length > 0) {
            const matched = normalizedActualStatuses.filter((s) => this.#options.forbiddenStatuses.includes(s));
            if (matched.length > 0) {
                this.#errorMessage = `Domain "${domainLabel}" has forbidden status: ${[...new Set(matched)].join(', ')}.`;
                return false;
            }
        }

        if (this.#options.allowedStatuses && this.#options.allowedStatuses.length > 0) {
            const hasAllowed = normalizedActualStatuses.some((s) => this.#options.allowedStatuses.includes(s));
            if (!hasAllowed) {
                const got = actualStatuses.length > 0 ? actualStatuses.join(', ') : 'none';
                this.#errorMessage = `Domain "${domainLabel}" status mismatch. Expected one of: [${this.#options.allowedStatuses.join(', ')}]. Got: [${got}].`;
                return false;
            }
        }

        if (this.#options.expectedNameservers && this.#options.expectedNameservers.length > 0) {
            const actualNs = new Set((info.nameservers || []).map(normalizeHost));
            const missingNs = this.#options.expectedNameservers.filter((ns) => !actualNs.has(ns));
            if (missingNs.length > 0) {
                const got = actualNs.size > 0 ? [...actualNs].join(', ') : 'none';
                this.#errorMessage = `Domain "${domainLabel}" missing expected nameserver(s): [${missingNs.join(', ')}]. Got: [${got}].`;
                return false;
            }
        }

        if (!info.expirationDate) {
            if (this.#options.requireExpirationDate) {
                this.#errorMessage = `Domain "${domainLabel}" expiration date is unavailable from ${info.source || 'registry'} (set requireExpirationDate: false for registries that omit expiry dates, e.g. .lv).`;
                return false;
            }
            return true;
        }

        const expiryMs = Date.parse(info.expirationDate);
        if (Number.isNaN(expiryMs)) {
            this.#errorMessage = `Domain "${domainLabel}" has invalid expiration date "${info.expirationDate}".`;
            return false;
        }

        const nowMs = resolveNowMs(this.#options.now, 'HasValidDomain');
        if (expiryMs <= nowMs) {
            const expiredDays = ((nowMs - expiryMs) / MS_PER_DAY).toFixed(1);
            this.#errorMessage = `Domain "${domainLabel}" expired ${expiredDays} day(s) ago (on ${new Date(expiryMs).toISOString()}).`;
            return false;
        }

        const daysRemaining = (expiryMs - nowMs) / MS_PER_DAY;
        if (daysRemaining < this.#options.minDaysRemaining) {
            this.#errorMessage = `Domain "${domainLabel}" expires in ${daysRemaining.toFixed(1)} day(s) (minimum required: ${this.#options.minDaysRemaining}, expires ${new Date(expiryMs).toISOString()}).`;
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
