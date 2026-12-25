import net from 'node:net';
import AbstractValidator from './AbstractValidator.js';
import { expandIpv6Groups, normalizeHost } from '../helpers.js';

const DEFAULT_IP_ZONES = [
    'zen.spamhaus.org',
    'b.barracudacentral.org',
    'bl.spamcop.net'
];

const DEFAULT_DOMAIN_ZONES = [
    'dbl.spamhaus.org',
    'multi.surbl.org'
];

// RFC 5782 / Spamhaus query-error & policy-block return codes (not actual listings)
const DNSBL_ERROR_CODES = new Set([
    '127.255.255.252', // Typing error in DNSBL name
    '127.255.255.254', // Query via public/open resolver
    '127.255.255.255'  // Excessive number of queries
]);

export default class NotOnDnsbl extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {'ip'|'domain'} [options.mode='ip']
     * @param {string[]} [options.zones]
     * @param {string|string[]|null} [options.ip=null]
     * @param {string|null} [options.hostname=null]
     * @param {boolean} [options.includeTxtReason=true]
     * @param {boolean} [options.failOnZoneError=true]
     * @param {string[]} [options.ignoreReturnCodes=[]]
     */
    constructor(options = {}) {
        super();

        const mode = options.mode ?? 'ip';
        if (mode !== 'ip' && mode !== 'domain') {
            throw new Error(`NotOnDnsbl option "mode" must be "ip" or "domain", got "${mode}".`);
        }

        const defaultZones = mode === 'ip' ? DEFAULT_IP_ZONES : DEFAULT_DOMAIN_ZONES;
        const zones = options.zones !== undefined ? options.zones : defaultZones;
        if (!Array.isArray(zones) || zones.length === 0) {
            throw new Error('NotOnDnsbl option "zones" must be a non-empty array of zone strings.');
        }
        for (const zone of zones) {
            if (typeof zone !== 'string' || zone.trim().length === 0) {
                throw new Error('NotOnDnsbl option "zones" must contain only non-empty strings.');
            }
        }

        let explicitIps = null;
        if (options.ip !== undefined && options.ip !== null) {
            const list = Array.isArray(options.ip) ? options.ip : [options.ip];
            if (list.length === 0) {
                throw new Error('NotOnDnsbl option "ip" must not be an empty array.');
            }
            for (const ip of list) {
                if (typeof ip !== 'string' || net.isIP(ip) === 0) {
                    throw new Error(`NotOnDnsbl option "ip" contains invalid IP address "${ip}".`);
                }
            }
            explicitIps = list;
        }

        if (options.hostname !== undefined && options.hostname !== null && typeof options.hostname !== 'string') {
            throw new Error('NotOnDnsbl option "hostname" must be a string or null.');
        }

        const ignoreReturnCodes = options.ignoreReturnCodes !== undefined ? options.ignoreReturnCodes : [];
        if (!Array.isArray(ignoreReturnCodes)) {
            throw new Error('NotOnDnsbl option "ignoreReturnCodes" must be an array of IPv4 code strings.');
        }

        this.#options = {
            mode,
            zones: zones.map(normalizeHost),
            ip: explicitIps,
            hostname: options.hostname ? normalizeHost(options.hostname) : null,
            includeTxtReason: options.includeTxtReason ?? true,
            failOnZoneError: options.failOnZoneError ?? true,
            ignoreReturnCodes: new Set(ignoreReturnCodes)
        };
    }

    /**
     * Reverses an IPv4 address (octet order) or IPv6 address (full 32 hex nibble order)
     * for DNSBL queries per RFC 5782.
     *
     * @param {string} ip
     * @returns {string}
     */
    static reverseIp(ip) {
        const family = net.isIP(ip);
        if (family === 4) {
            return ip.split('.').reverse().join('.');
        }

        if (family === 6) {
            const expanded = expandIpv6Groups(ip).join('');
            return expanded.split('').reverse().join('.');
        }

        throw new Error(`Invalid IP address for DNSBL lookup: "${ip}".`);
    }

    /**
     * Resolves target IPs or domains based on mode and request context.
     *
     * @param {Object} request
     * @returns {Promise<{ targets: string[], error: string|null }>}
     */
    async #resolveTargets$(request) {
        if (this.#options.mode === 'domain') {
            const host = this.#options.hostname
                || (typeof request.getHostname === 'function' ? normalizeHost(request.getHostname()) : '');
            if (!host) {
                return { targets: [], error: 'Cannot run DNSBL domain check: unable to determine hostname.' };
            }
            return { targets: [host], error: null };
        }

        if (this.#options.ip) {
            return { targets: this.#options.ip, error: null };
        }

        const reqIp = typeof request.getIp === 'function' ? request.getIp() : null;
        if (reqIp && net.isIP(reqIp) !== 0) {
            return { targets: [reqIp], error: null };
        }

        const host = typeof request.getHostname === 'function' ? normalizeHost(request.getHostname()) : '';
        if (host && net.isIP(host) !== 0) {
            return { targets: [host], error: null };
        }

        const aResult = await request.resolve$('A', host || null);
        if (!aResult.records || aResult.records.length === 0) {
            const codeHint = aResult.errorCode ? ` (${aResult.errorCode})` : '';
            return {
                targets: [],
                error: `Cannot run DNSBL IP check: no A records found for "${host || 'target'}"${codeHint}.`
            };
        }

        return { targets: aResult.records, error: null };
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const request = this.getRequest();

        if (!request || typeof request.resolve$ !== 'function') {
            this.#errorMessage = 'Request driver does not support DNS resolution (missing resolve$()).';
            return false;
        }

        const { targets, error: targetError } = await this.#resolveTargets$(request);
        if (targetError) {
            this.#errorMessage = targetError;
            return false;
        }

        const listings = [];
        const zoneErrors = [];

        for (const target of targets) {
            const prefix = this.#options.mode === 'ip'
                ? NotOnDnsbl.reverseIp(target)
                : normalizeHost(target);

            for (const zone of this.#options.zones) {
                const queryName = `${prefix}.${zone}`;
                const aResult = await request.resolve$('A', queryName);
                const returnCodes = (aResult.records || []).filter(
                    (code) => typeof code === 'string' && code.startsWith('127.') && !this.#options.ignoreReturnCodes.has(code)
                );

                if (returnCodes.length === 0) {
                    continue;
                }

                const errorCodes = returnCodes.filter((code) => DNSBL_ERROR_CODES.has(code));
                const listingCodes = returnCodes.filter((code) => !DNSBL_ERROR_CODES.has(code));

                if (listingCodes.length > 0) {
                    let reason = null;
                    if (this.#options.includeTxtReason) {
                        try {
                            const txtResult = await request.resolve$('TXT', queryName);
                            if (txtResult.records && txtResult.records.length > 0) {
                                reason = txtResult.records
                                    .map((parts) => (Array.isArray(parts) ? parts.join('') : String(parts)))
                                    .join('; ');
                            }
                        } catch {
                            // TXT reason lookup is best-effort only
                        }
                    }

                    listings.push({ target, zone, codes: listingCodes, reason });
                }

                if (errorCodes.length > 0 && this.#options.failOnZoneError) {
                    zoneErrors.push({ target, zone, codes: errorCodes });
                }
            }
        }

        if (listings.length === 0 && zoneErrors.length === 0) {
            return true;
        }

        const parts = [];
        if (listings.length > 0) {
            const formatted = listings.map(({ target, zone, codes, reason }) => {
                const reasonSuffix = reason ? ` - ${reason}` : '';
                return `${target} on ${zone} (${codes.join(', ')}${reasonSuffix})`;
            });
            parts.push(`Listed on DNSBL: ${formatted.join('; ')}.`);
        }

        if (zoneErrors.length > 0) {
            const formatted = zoneErrors.map(({ target, zone, codes }) => {
                const hint = codes.includes('127.255.255.254')
                    ? ' (query blocked - public/open resolver rejected)'
                    : '';
                return `${target} on ${zone} (${codes.join(', ')})${hint}`;
            });
            parts.push(`DNSBL query error: ${formatted.join('; ')}.`);
        }

        this.#errorMessage = parts.join(' ');
        return false;
    }

    /**
     * @returns {Promise<string>}
     */
    async errorMessage$() {
        return this.#errorMessage;
    }
}
