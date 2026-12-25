import AbstractValidator from './AbstractValidator.js';
import { getHeaderValue } from './HasHeader.js';

const HSTS_MAX_AGE_RE = /(?:^|;)\s*max-age\s*=\s*"?(\d+)"?(?=\s*(?:;|$))/i;
const CSP_FRAME_ANCESTORS_RE = /(?:^|;)\s*frame-ancestors\s+([^;]+)/i;

export default class HasSecurityHeaders extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {boolean} [options.hsts=true]
     * @param {number} [options.minHstsMaxAge=1]
     * @param {boolean} [options.contentTypeOptions=true]
     * @param {boolean} [options.frameOptions=true]
     * @param {boolean} [options.referrerPolicy=true]
     * @param {boolean} [options.contentSecurityPolicy=false]
     * @param {boolean} [options.permissionsPolicy=false]
     * @param {boolean} [options.forbidPoweredBy=false]
     */
    constructor(options = {}) {
        super();

        const minHstsMaxAge = options.minHstsMaxAge !== undefined ? options.minHstsMaxAge : 1;
        if (!Number.isInteger(minHstsMaxAge) || minHstsMaxAge < 0) {
            throw new Error('HasSecurityHeaders option "minHstsMaxAge" must be a non-negative integer.');
        }

        this.#options = {
            hsts: options.hsts ?? true,
            minHstsMaxAge,
            contentTypeOptions: options.contentTypeOptions ?? true,
            frameOptions: options.frameOptions ?? true,
            referrerPolicy: options.referrerPolicy ?? true,
            contentSecurityPolicy: options.contentSecurityPolicy ?? false,
            permissionsPolicy: options.permissionsPolicy ?? false,
            forbidPoweredBy: options.forbidPoweredBy ?? false
        };
    }

    /**
     * @returns {Promise<Object>}
     */
    async getValue$() {
        return this.getRequest().getResponseHeaders$();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const headers = await this.getValue$();
        const violations = [];

        if (this.#options.hsts) {
            const hsts = getHeaderValue(headers, 'strict-transport-security');
            if (!hsts) {
                violations.push('missing Strict-Transport-Security');
            } else {
                const match = hsts.match(HSTS_MAX_AGE_RE);
                if (!match) {
                    violations.push(`Strict-Transport-Security missing max-age directive (got "${hsts}")`);
                } else {
                    const maxAge = Number(match[1]);
                    if (maxAge < this.#options.minHstsMaxAge) {
                        violations.push(`Strict-Transport-Security max-age=${maxAge} is below minimum ${this.#options.minHstsMaxAge}`);
                    }
                }
            }
        }

        if (this.#options.contentTypeOptions) {
            const xcto = getHeaderValue(headers, 'x-content-type-options');
            if (!xcto || xcto.trim().toLowerCase() !== 'nosniff') {
                violations.push(`X-Content-Type-Options must be "nosniff" (got ${xcto ? `"${xcto}"` : 'missing'})`);
            }
        }

        const csp = getHeaderValue(headers, 'content-security-policy');
        if (this.#options.frameOptions) {
            const xfo = getHeaderValue(headers, 'x-frame-options');
            const validXfo = xfo && ['deny', 'sameorigin'].includes(xfo.trim().toLowerCase());
            const cspFrameMatch = csp ? csp.match(CSP_FRAME_ANCESTORS_RE) : null;
            const validCspFrameAncestors = Boolean(cspFrameMatch && cspFrameMatch[1].trim() !== '*');
            if (!validXfo && !validCspFrameAncestors) {
                violations.push(`missing clickjacking protection (set X-Frame-Options to DENY/SAMEORIGIN or CSP frame-ancestors; got X-Frame-Options: ${xfo ? `"${xfo}"` : 'missing'})`);
            }
        }

        if (this.#options.referrerPolicy) {
            const rp = getHeaderValue(headers, 'referrer-policy');
            if (!rp || rp.trim().length === 0) {
                violations.push('missing Referrer-Policy');
            }
        }

        if (this.#options.contentSecurityPolicy) {
            if (!csp || csp.trim().length === 0) {
                violations.push('missing Content-Security-Policy');
            }
        }

        if (this.#options.permissionsPolicy) {
            const pp = getHeaderValue(headers, 'permissions-policy');
            if (!pp || pp.trim().length === 0) {
                violations.push('missing Permissions-Policy');
            }
        }

        if (this.#options.forbidPoweredBy) {
            const poweredBy = getHeaderValue(headers, 'x-powered-by');
            if (poweredBy !== null) {
                violations.push(`forbidden X-Powered-By header present ("${poweredBy}")`);
            }
        }

        if (violations.length > 0) {
            this.#errorMessage = `Security header check failed: ${violations.join('; ')}.`;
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
