import tls from 'node:tls';
import AbstractValidator from './AbstractValidator.js';
import { resolveNowMs } from '../helpers.js';

const MS_PER_DAY = 86400000;

const TLS_VERSION_RANK = {
    'TLSv1': 1,
    'TLSv1.1': 2,
    'TLSv1.2': 3,
    'TLSv1.3': 4
};

/**
 * Normalizes a non-negative finite number option or throws a descriptive Error.
 *
 * @param {number} value
 * @param {string} name
 * @returns {number}
 */
function validateNonNegativeNumber(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error(`HasValidSslCertificate option "${name}" must be a non-negative finite number.`);
    }
    return value;
}

/**
 * Formats an X.509 issuer/subject object into a compact human-readable string.
 *
 * @param {Object|null|undefined} subject
 * @returns {string}
 */
function formatDistinguishedName(subject) {
    if (!subject || typeof subject !== 'object') {
        return 'unknown';
    }
    const parts = [];
    for (const [key, value] of Object.entries(subject)) {
        const text = Array.isArray(value) ? value.join(', ') : String(value);
        if (text) {
            parts.push(`${key}=${text}`);
        }
    }
    return parts.length > 0 ? parts.join(', ') : 'unknown';
}

export default class HasValidSslCertificate extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {number} [options.minDaysRemaining=14]
     * @param {boolean} [options.requireAuthorized=true]
     * @param {boolean} [options.checkHostname=true]
     * @param {string|null} [options.expectedHostname=null]
     * @param {'TLSv1'|'TLSv1.1'|'TLSv1.2'|'TLSv1.3'|null} [options.minTlsVersion=null]
     * @param {string|RegExp|null} [options.expectedIssuer=null]
     * @param {boolean} [options.checkChainExpiry=false]
     * @param {number|null} [options.minChainDaysRemaining=null]
     * @param {Function|Date|number} [options.now]
     */
    constructor(options = {}) {
        super();

        const minDaysRemaining = options.minDaysRemaining !== undefined
            ? validateNonNegativeNumber(options.minDaysRemaining, 'minDaysRemaining')
            : 14;

        const minTlsVersion = options.minTlsVersion ?? null;
        if (minTlsVersion !== null && !Object.prototype.hasOwnProperty.call(TLS_VERSION_RANK, minTlsVersion)) {
            throw new Error(
                `HasValidSslCertificate option "minTlsVersion" must be one of ${Object.keys(TLS_VERSION_RANK).join(', ')}.`
            );
        }

        const expectedIssuer = options.expectedIssuer ?? null;
        if (expectedIssuer !== null && typeof expectedIssuer !== 'string' && !(expectedIssuer instanceof RegExp)) {
            throw new Error('HasValidSslCertificate option "expectedIssuer" must be a string, RegExp, or null.');
        }

        const minChainDaysRemaining = options.minChainDaysRemaining !== undefined && options.minChainDaysRemaining !== null
            ? validateNonNegativeNumber(options.minChainDaysRemaining, 'minChainDaysRemaining')
            : null;

        if (options.expectedHostname !== undefined && options.expectedHostname !== null && typeof options.expectedHostname !== 'string') {
            throw new Error('HasValidSslCertificate option "expectedHostname" must be a string or null.');
        }

        this.#options = {
            minDaysRemaining,
            requireAuthorized: options.requireAuthorized ?? true,
            checkHostname: options.checkHostname ?? true,
            expectedHostname: options.expectedHostname ?? null,
            minTlsVersion,
            expectedIssuer,
            checkChainExpiry: options.checkChainExpiry ?? false,
            minChainDaysRemaining,
            now: options.now !== undefined ? options.now : () => Date.now()
        };
    }

    /**
     * Resolves the target hostname for certificate identity verification.
     *
     * @param {Object} request
     * @returns {string|null}
     */
    #resolveHostname(request) {
        if (this.#options.expectedHostname) {
            return this.#options.expectedHostname;
        }
        if (typeof request.getHostname === 'function') {
            const host = request.getHostname();
            if (host) return host;
        }
        if (typeof request.getUrl === 'function') {
            try {
                const parsed = new URL(request.getUrl());
                return parsed.hostname.replace(/^\[|\]$/g, '') || null;
            } catch {
                return null;
            }
        }
        return null;
    }

    /**
     * Validates a single certificate's validity window against nowMs and minDays.
     *
     * @param {Object} cert
     * @param {number} nowMs
     * @param {number} minDays
     * @param {string} label
     * @returns {string|null} Error message on failure, or null when valid.
     */
    #validateValidityWindow(cert, nowMs, minDays, label) {
        const validFromMs = Date.parse(cert.valid_from);
        const validToMs = Date.parse(cert.valid_to);

        if (Number.isNaN(validFromMs) || Number.isNaN(validToMs)) {
            return `${label} has invalid validity dates (valid_from="${cert.valid_from}", valid_to="${cert.valid_to}").`;
        }

        if (nowMs < validFromMs) {
            return `${label} is not yet valid (valid from ${new Date(validFromMs).toISOString()}).`;
        }

        if (validToMs <= nowMs) {
            const expiredDays = ((nowMs - validToMs) / MS_PER_DAY).toFixed(1);
            return `${label} expired ${expiredDays} day(s) ago (on ${new Date(validToMs).toISOString()}).`;
        }

        const daysRemaining = (validToMs - nowMs) / MS_PER_DAY;
        if (daysRemaining < minDays) {
            return `${label} expires in ${daysRemaining.toFixed(1)} day(s) (minimum required: ${minDays}, expires ${new Date(validToMs).toISOString()}).`;
        }

        return null;
    }

    /**
     * Validates issuer against expected string (case-insensitive substring) or RegExp.
     *
     * @param {Object} cert
     * @returns {boolean}
     */
    #matchesIssuer(cert) {
        const expected = this.#options.expectedIssuer;
        if (!expected) return true;

        const issuer = cert.issuer || {};
        const candidates = [
            issuer.O,
            issuer.CN,
            formatDistinguishedName(issuer)
        ]
            .flat()
            .filter(Boolean)
            .map(String);

        if (expected instanceof RegExp) {
            return candidates.some((candidate) => {
                expected.lastIndex = 0;
                return expected.test(candidate);
            });
        }

        const needle = expected.toLowerCase();
        return candidates.some((candidate) => candidate.toLowerCase().includes(needle));
    }

    /**
     * @returns {Promise<Object|null>}
     */
    async getValue$() {
        const request = this.getRequest();
        if (!request || typeof request.getTlsInfo$ !== 'function') {
            return null;
        }
        return request.getTlsInfo$();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const request = this.getRequest();

        if (!request || typeof request.getTlsInfo$ !== 'function') {
            this.#errorMessage = 'Request driver does not support TLS inspection (missing getTlsInfo$()).';
            return false;
        }

        const tlsInfo = await request.getTlsInfo$();
        if (!tlsInfo || !tlsInfo.certificate) {
            this.#errorMessage = 'No TLS certificate information available (is the endpoint using HTTPS/TLS?).';
            return false;
        }

        if (this.#options.requireAuthorized && !tlsInfo.authorized) {
            this.#errorMessage = `SSL certificate is not trusted/authorized (${tlsInfo.authorizationError || 'unknown reason'}).`;
            return false;
        }

        if (this.#options.minTlsVersion) {
            const actualRank = TLS_VERSION_RANK[tlsInfo.protocol] || 0;
            const minRank = TLS_VERSION_RANK[this.#options.minTlsVersion];
            if (actualRank < minRank) {
                this.#errorMessage = `TLS protocol version too low. Expected at least ${this.#options.minTlsVersion}, got ${tlsInfo.protocol || 'unknown'}.`;
                return false;
            }
        }

        const nowMs = resolveNowMs(this.#options.now, 'HasValidSslCertificate');
        const leafError = this.#validateValidityWindow(
            tlsInfo.certificate,
            nowMs,
            this.#options.minDaysRemaining,
            'SSL certificate'
        );
        if (leafError) {
            this.#errorMessage = leafError;
            return false;
        }

        if (this.#options.checkHostname) {
            const hostname = this.#resolveHostname(request);
            if (!hostname) {
                this.#errorMessage = 'Cannot verify SSL certificate hostname: unable to determine target hostname.';
                return false;
            }
            const identityError = tls.checkServerIdentity(hostname, tlsInfo.certificate);
            if (identityError) {
                this.#errorMessage = `SSL certificate hostname mismatch for "${hostname}": ${identityError.message}`;
                return false;
            }
        }

        if (this.#options.expectedIssuer && !this.#matchesIssuer(tlsInfo.certificate)) {
            const actualIssuer = formatDistinguishedName(tlsInfo.certificate.issuer);
            this.#errorMessage = `SSL certificate issuer mismatch. Expected: ${this.#options.expectedIssuer}. Got: ${actualIssuer}.`;
            return false;
        }

        if (this.#options.checkChainExpiry) {
            const minChainDays = this.#options.minChainDaysRemaining !== null
                ? this.#options.minChainDaysRemaining
                : this.#options.minDaysRemaining;

            const visited = new Set([tlsInfo.certificate]);
            if (tlsInfo.certificate.fingerprint256) {
                visited.add(tlsInfo.certificate.fingerprint256);
            }

            let current = tlsInfo.certificate.issuerCertificate;
            let depth = 1;
            while (current && Object.keys(current).length > 0) {
                const key = current.fingerprint256 || current;
                if (visited.has(current) || visited.has(key)) {
                    break;
                }
                visited.add(current);
                visited.add(key);

                const cn = current.subject?.CN || `depth ${depth}`;
                const chainError = this.#validateValidityWindow(
                    current,
                    nowMs,
                    minChainDays,
                    `SSL chain certificate (${cn})`
                );
                if (chainError) {
                    this.#errorMessage = chainError;
                    return false;
                }

                current = current.issuerCertificate;
                depth++;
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
