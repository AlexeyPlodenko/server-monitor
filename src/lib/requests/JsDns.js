import dns from 'node:dns/promises';
import net from 'node:net';

export const SUPPORTED_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'CAA', 'SOA', 'SRV', 'PTR'];

const SUPPORTED_SET = new Set(SUPPORTED_RECORD_TYPES);

const RESOLVER_METHOD_BY_TYPE = {
    A: 'resolve4',
    AAAA: 'resolve6',
    CNAME: 'resolveCname',
    MX: 'resolveMx',
    TXT: 'resolveTxt',
    NS: 'resolveNs',
    CAA: 'resolveCaa',
    SOA: 'resolveSoa',
    SRV: 'resolveSrv',
    PTR: 'resolvePtr'
};

/**
 * Extracts a clean hostname or IP from a URL or bare host string.
 *
 * @param {string} target
 * @returns {string}
 */
function parseDnsHostname(target) {
    if (!target || typeof target !== 'string') {
        throw new Error('JsDns requires a non-empty URL or hostname.');
    }

    const trimmed = target.trim();
    if (net.isIP(trimmed)) {
        return trimmed;
    }

    const withScheme = trimmed.includes('://') ? trimmed : `dns://${trimmed}`;
    const parsed = new URL(withScheme);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!hostname) {
        throw new Error(`Invalid DNS target "${target}": missing hostname.`);
    }

    return hostname;
}

/**
 * JsDns resolves DNS records using node:dns/promises with per-(hostname, type) caching
 * and optional custom nameserver configuration.
 */
export default class JsDns {
    #url;
    #hostname;
    #options = {};
    #ip = null;
    #resolver;
    #cache = new Map();
    #totalDurationMs = 0;

    #timings = {
        dnsLookup: null,
        total: null
    };

    /**
     * @param {string} url
     * @param {Object|string} [options={}]
     * @param {string} [options.ip]
     * @param {string[]} [options.nameservers]
     * @param {number} [options.timeout=5000]
     * @param {number} [options.tries=2]
     * @param {Object} [options.resolver] Custom resolver instance (useful for tests)
     */
    constructor(url, options = {}) {
        this.#hostname = parseDnsHostname(url);
        this.#url = url;

        if (typeof options === 'string') {
            this.#options = { ip: options };
            this.#ip = options;
        } else if (options && typeof options === 'object') {
            this.#options = { ...options };
            this.#ip = options.ip || null;
        }

        if (this.#options.resolver) {
            this.#resolver = this.#options.resolver;
        } else {
            const timeout = this.#options.timeout !== undefined ? this.#options.timeout : 5000;
            const tries = this.#options.tries !== undefined ? this.#options.tries : 2;
            this.#resolver = new dns.Resolver({ timeout, tries });

            if (this.#options.nameservers !== undefined) {
                if (!Array.isArray(this.#options.nameservers) || this.#options.nameservers.length === 0) {
                    throw new Error('JsDns option "nameservers" must be a non-empty array of server IP strings.');
                }
                for (const server of this.#options.nameservers) {
                    if (typeof server !== 'string' || server.trim().length === 0) {
                        throw new Error('JsDns option "nameservers" must contain only non-empty strings.');
                    }
                }
                this.#resolver.setServers(this.#options.nameservers);
            }
        }
    }

    /**
     * @returns {string}
     */
    getUrl() {
        return this.#url;
    }

    /**
     * @returns {string}
     */
    getHostname() {
        return this.#hostname;
    }

    /**
     * @returns {string|null}
     */
    getIp() {
        return this.#ip;
    }

    /**
     * @returns {Object}
     */
    getOptions() {
        return this.#options;
    }

    /**
     * @returns {{dnsLookup: number|null, total: number|null}}
     */
    getTimings() {
        return this.#timings;
    }

    /**
     * @returns {Promise<number>}
     */
    async getLoadTimeMs$() {
        if (this.#timings.total === null) {
            await this.resolve$('A');
        }
        return this.#timings.total;
    }

    /**
     * Resolves DNS records for the configured hostname (or hostnameOverride) and caches the result.
     * Returns empty `records` with `errorCode` for ENODATA / ENOTFOUND instead of rejecting.
     *
     * @param {string} recordType
     * @param {string|null} [hostnameOverride=null]
     * @returns {Promise<{hostname: string, recordType: string, records: Array, errorCode: string|null}>}
     */
    async resolve$(recordType, hostnameOverride = null) {
        if (typeof recordType !== 'string') {
            throw new Error(`Unsupported DNS record type "${recordType}".`);
        }

        const type = recordType.trim().toUpperCase();
        if (!SUPPORTED_SET.has(type)) {
            throw new Error(`Unsupported DNS record type "${recordType}". Supported: ${SUPPORTED_RECORD_TYPES.join(', ')}.`);
        }

        const targetHost = (hostnameOverride ? parseDnsHostname(hostnameOverride) : this.#hostname);
        const cacheKey = `${targetHost.toLowerCase()}:${type}`;

        if (this.#cache.has(cacheKey)) {
            return this.#cache.get(cacheKey);
        }

        const methodName = RESOLVER_METHOD_BY_TYPE[type];
        const startTime = Date.now();
        let result;

        try {
            const raw = await this.#resolver[methodName](targetHost);
            const records = type === 'SOA'
                ? (raw ? [raw] : [])
                : (Array.isArray(raw) ? raw : []);

            result = {
                hostname: targetHost,
                recordType: type,
                records,
                errorCode: null
            };
        } catch (err) {
            if (err && (err.code === 'ENODATA' || err.code === 'ENOTFOUND')) {
                result = {
                    hostname: targetHost,
                    recordType: type,
                    records: [],
                    errorCode: err.code
                };
            } else {
                throw err;
            }
        } finally {
            const elapsed = Date.now() - startTime;
            this.#totalDurationMs += elapsed;
            this.#timings.dnsLookup = this.#totalDurationMs;
            this.#timings.total = this.#totalDurationMs;
        }

        this.#cache.set(cacheKey, result);
        return result;
    }
}
