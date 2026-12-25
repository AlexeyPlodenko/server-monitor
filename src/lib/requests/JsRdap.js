import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { normalizeDomainStatus } from '../helpers.js';

const DEFAULT_BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const IANA_WHOIS_SERVER = 'whois.iana.org';

const bootstrapCache = new Map(); // bootstrapUrl -> { expiresAt, services: Map<tld, string> }
const whoisReferralCache = new Map(); // tld -> { expiresAt, server: string }

const WHOIS_EXPIRY_PATTERNS = [
    /^(?:registry expiry date|registrar registration expiration date|expiration date|expiry date|expires on|expires|paid-till|expire|renewal date|valid until)\s*:\s*(.+)$/i
];

const WHOIS_REG_DATE_PATTERNS = [
    /^(?:creation date|registered on|registered|created|registration date)\s*:\s*(.+)$/i
];

const WHOIS_UPDATED_PATTERNS = [
    /^(?:updated date|last modified|last updated|changed|modified)\s*:\s*(.+)$/i
];

/**
 * Normalizes a domain name from a URL or bare host string.
 *
 * @param {string} input
 * @param {boolean} stripWww
 * @returns {string}
 */
function parseDomain(input, stripWww) {
    if (!input || typeof input !== 'string') {
        throw new Error('JsRdap requires a non-empty URL or domain name.');
    }

    const trimmed = input.trim();
    const withScheme = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    let hostname = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

    if (!hostname) {
        throw new Error(`Invalid domain target "${input}".`);
    }

    if (stripWww && hostname.startsWith('www.')) {
        const parts = hostname.split('.');
        if (parts.length >= 3) {
            hostname = parts.slice(1).join('.');
        }
    }

    return hostname;
}

/**
 * Extracts the top-level domain label from a normalized domain string.
 *
 * @param {string} domain
 * @returns {string}
 */
function getTld(domain) {
    const parts = domain.split('.').filter(Boolean);
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : domain.toLowerCase();
}

/**
 * Ensures a base URL ends with a single trailing slash.
 *
 * @param {string} url
 * @returns {string}
 */
function ensureTrailingSlash(url) {
    return url.endsWith('/') ? url : `${url}/`;
}

/**
 * Performs an HTTP(S) GET request and parses the JSON body, following redirects.
 *
 * @param {string} url
 * @param {number} timeoutMs
 * @param {number} maxRedirects
 * @returns {Promise<{ statusCode: number, json: Object|null }>}
 */
function defaultFetchJson$(url, timeoutMs, maxRedirects) {
    return new Promise((resolve, reject) => {
        const currentUrl = new URL(url);
        if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
            reject(new Error(`Unsupported RDAP protocol "${currentUrl.protocol}" for URL "${url}".`));
            return;
        }
        const client = currentUrl.protocol === 'https:' ? https : http;

        const req = client.request(currentUrl, {
            method: 'GET',
            agent: false,
            timeout: timeoutMs,
            headers: {
                'accept': 'application/rdap+json, application/json',
                'user-agent': 'server-monitor-rdap/1.0'
            }
        }, (res) => {
            const statusCode = res.statusCode || 0;
            if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
                res.resume();
                if (maxRedirects <= 0) {
                    reject(new Error(`RDAP request exceeded maximum redirects for "${url}".`));
                    return;
                }
                const nextUrl = new URL(res.headers.location, currentUrl).toString();
                defaultFetchJson$(nextUrl, timeoutMs, maxRedirects - 1).then(resolve, reject);
                return;
            }

            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => {
                if (statusCode === 404) {
                    resolve({ statusCode, json: null });
                    return;
                }
                if (statusCode < 200 || statusCode >= 300) {
                    reject(new Error(`RDAP request to "${url}" returned HTTP ${statusCode}.`));
                    return;
                }
                try {
                    resolve({ statusCode, json: JSON.parse(body) });
                } catch (err) {
                    reject(new Error(`RDAP response from "${url}" was not valid JSON: ${err.message}`));
                }
            });
            res.on('error', reject);
        });

        req.on('timeout', () => {
            req.destroy(new Error(`RDAP request to "${url}" timed out.`));
        });
        req.on('error', reject);
        req.end();
    });
}

/**
 * Performs a raw TCP port-43 WHOIS query.
 *
 * @param {string} server
 * @param {string} query
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
function defaultQueryWhois$(server, query, timeoutMs) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let data = '';
        const socket = net.createConnection({ host: server, port: 43 });
        socket.setEncoding('utf8');
        socket.setTimeout(timeoutMs);

        const fail = (err) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            reject(err);
        };

        socket.on('connect', () => {
            socket.write(`${query}\r\n`);
        });

        socket.on('data', (chunk) => {
            data += chunk;
        });

        socket.on('end', () => {
            if (settled) return;
            settled = true;
            resolve(data);
        });

        socket.on('timeout', () => {
            fail(new Error(`WHOIS query to "${server}" for "${query}" timed out.`));
        });

        socket.on('error', fail);
    });
}

/**
 * Extracts a valid ISO date string from a WHOIS date value, or null if unparseable.
 *
 * @param {string} raw
 * @returns {string|null}
 */
function parseDateValue(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) {
        return new Date(parsed).toISOString();
    }
    return null;
}

/**
 * JsRdap queries domain registration & expiration data via the IANA RDAP bootstrap
 * registry (RFC 9224), automatically falling back to port-43 WHOIS via whois.iana.org
 * referral for ccTLDs without an RDAP server (e.g. .lv).
 */
export default class JsRdap {
    #url;
    #domain;
    #options = {};
    #loaded = false;
    #domainInfo = null;
    #startTime = null;
    #endTime = null;
    #timings = {
        total: null
    };

    /**
     * Clears in-memory RDAP bootstrap and WHOIS referral caches.
     */
    static clearCaches() {
        bootstrapCache.clear();
        whoisReferralCache.clear();
    }

    /**
     * Parses an RDAP JSON domain response into a normalized domain info object.
     *
     * @param {Object} json
     * @param {string} domain
     * @returns {{domain: string, source: 'rdap', expirationDate: string|null, registrationDate: string|null, lastChangedDate: string|null, statuses: string[], nameservers: string[], registrar: string|null, raw: Object}}
     */
    static parseRdapResponse(json, domain) {
        if (!json || typeof json !== 'object') {
            throw new Error(`Invalid RDAP response for domain "${domain}".`);
        }

        let expirationDate = null;
        let registrationDate = null;
        let lastChangedDate = null;

        if (Array.isArray(json.events)) {
            for (const event of json.events) {
                if (!event || typeof event !== 'object') continue;
                const action = String(event.eventAction || '').trim().toLowerCase();
                const dateIso = parseDateValue(event.eventDate);
                if (!dateIso) continue;
                if (action === 'expiration') expirationDate = dateIso;
                else if (action === 'registration') registrationDate = dateIso;
                else if (action === 'last changed') lastChangedDate = dateIso;
            }
        }

        const statuses = Array.isArray(json.status)
            ? [...new Set(json.status.map(normalizeDomainStatus).filter(Boolean))]
            : [];

        const nameservers = Array.isArray(json.nameservers)
            ? [...new Set(
                json.nameservers
                    .map((ns) => String(ns?.ldhName || '').trim().replace(/\.$/, '').toLowerCase())
                    .filter(Boolean)
            )]
            : [];

        let registrar = null;
        if (Array.isArray(json.entities)) {
            const regEntity = json.entities.find(
                (entity) => Array.isArray(entity?.roles) && entity.roles.some((r) => String(r).toLowerCase() === 'registrar')
            );
            if (regEntity && Array.isArray(regEntity.vcardArray) && Array.isArray(regEntity.vcardArray[1])) {
                const fnEntry = regEntity.vcardArray[1].find((entry) => Array.isArray(entry) && entry[0] === 'fn');
                if (fnEntry && typeof fnEntry[3] === 'string' && fnEntry[3].trim()) {
                    registrar = fnEntry[3].trim();
                }
            }
        }

        return {
            domain,
            source: 'rdap',
            expirationDate,
            registrationDate,
            lastChangedDate,
            statuses,
            nameservers,
            registrar,
            raw: json
        };
    }

    /**
     * Parses a plain-text WHOIS response into a normalized domain info object.
     *
     * @param {string} text
     * @param {string} domain
     * @returns {{domain: string, source: 'whois', expirationDate: string|null, registrationDate: string|null, lastChangedDate: string|null, statuses: string[], nameservers: string[], registrar: string|null, raw: string}}
     */
    static parseWhoisResponse(text, domain) {
        if (typeof text !== 'string') {
            throw new Error(`Invalid WHOIS response for domain "${domain}".`);
        }

        let expirationDate = null;
        let registrationDate = null;
        let lastChangedDate = null;
        let registrar = null;
        const statusSet = new Set();
        const nameserverSet = new Set();

        const lines = text.split(/\r?\n/);
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('%') || line.startsWith('#')) continue;

            if (!expirationDate) {
                for (const pattern of WHOIS_EXPIRY_PATTERNS) {
                    const match = line.match(pattern);
                    if (match) {
                        expirationDate = parseDateValue(match[1]);
                        break;
                    }
                }
            }

            if (!registrationDate) {
                for (const pattern of WHOIS_REG_DATE_PATTERNS) {
                    const match = line.match(pattern);
                    if (match) {
                        registrationDate = parseDateValue(match[1]);
                        break;
                    }
                }
            }

            if (!lastChangedDate) {
                for (const pattern of WHOIS_UPDATED_PATTERNS) {
                    const match = line.match(pattern);
                    if (match) {
                        lastChangedDate = parseDateValue(match[1]);
                        break;
                    }
                }
            }

            const statusMatch = line.match(/^(?:domain status|status)\s*:\s*(.+)$/i);
            if (statusMatch) {
                const cleaned = normalizeDomainStatus(
                    statusMatch[1].replace(/\s+https?:\/\/\S+$/i, '')
                );
                if (cleaned) {
                    statusSet.add(cleaned);
                }
            }

            const nsMatch = line.match(/^(?:name server|nserver|nameserver)\s*:\s*(.+)$/i);
            if (nsMatch) {
                const host = nsMatch[1].trim().split(/\s+/)[0].replace(/\.$/, '').toLowerCase();
                if (host) {
                    nameserverSet.add(host);
                }
            }

            if (!registrar) {
                const regMatch = line.match(/^registrar\s*:\s*(.+)$/i);
                if (regMatch && regMatch[1].trim()) {
                    registrar = regMatch[1].trim();
                }
            }
        }

        return {
            domain,
            source: 'whois',
            expirationDate,
            registrationDate,
            lastChangedDate,
            statuses: [...statusSet],
            nameservers: [...nameserverSet],
            registrar,
            raw: text
        };
    }

    /**
     * @param {string} url
     * @param {Object} [options={}]
     * @param {string} [options.domain]
     * @param {boolean} [options.stripWww=true]
     * @param {string|null} [options.rdapServer=null]
     * @param {string|null} [options.whoisServer=null]
     * @param {boolean} [options.whoisFallback=true]
     * @param {string} [options.bootstrapUrl='https://data.iana.org/rdap/dns.json']
     * @param {number} [options.timeout=10000]
     * @param {number} [options.maxRedirects=5]
     * @param {Function} [options.fetchJson$]
     * @param {Function} [options.queryWhois$]
     */
    constructor(url, options = {}) {
        const opts = options && typeof options === 'object' ? { ...options } : {};
        const stripWww = opts.stripWww ?? true;

        this.#url = url;
        this.#domain = opts.domain
            ? parseDomain(opts.domain, false)
            : parseDomain(url, stripWww);
        this.#options = {
            stripWww,
            rdapServer: opts.rdapServer ?? null,
            whoisServer: opts.whoisServer ?? null,
            whoisFallback: opts.whoisFallback ?? true,
            bootstrapUrl: opts.bootstrapUrl ?? DEFAULT_BOOTSTRAP_URL,
            timeout: opts.timeout ?? 10000,
            maxRedirects: opts.maxRedirects ?? 5,
            fetchJson$: opts.fetchJson$ ?? null,
            queryWhois$: opts.queryWhois$ ?? null
        };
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
    getDomain() {
        return this.#domain;
    }

    /**
     * @returns {Object}
     */
    getOptions() {
        return this.#options;
    }

    /**
     * @returns {{total: number|null}}
     */
    getTimings() {
        return this.#timings;
    }

    /**
     * @returns {Promise<number>}
     */
    async getLoadTimeMs$() {
        await this.load$();
        return this.#timings.total;
    }

    /**
     * Looks up the authoritative RDAP base URL for a TLD using IANA bootstrap JSON.
     *
     * @param {string} tld
     * @param {Function} fetchJson$
     * @returns {Promise<string|null>}
     */
    async #lookupRdapServer$(tld, fetchJson$) {
        const bootstrapUrl = this.#options.bootstrapUrl;
        let cached = bootstrapCache.get(bootstrapUrl);

        if (!cached || Date.now() >= cached.expiresAt) {
            const { json } = await fetchJson$(bootstrapUrl, this.#options.timeout, this.#options.maxRedirects);
            if (!json || !Array.isArray(json.services)) {
                throw new Error(`Invalid IANA RDAP bootstrap data from "${bootstrapUrl}".`);
            }

            const services = new Map();
            for (const entry of json.services) {
                if (!Array.isArray(entry) || entry.length < 2) continue;
                const [tlds, urls] = entry;
                if (!Array.isArray(tlds) || !Array.isArray(urls) || urls.length === 0) continue;

                const preferredUrl = urls.find((u) => typeof u === 'string' && u.startsWith('https://')) || urls[0];
                if (typeof preferredUrl !== 'string') continue;

                for (const label of tlds) {
                    services.set(String(label).trim().toLowerCase(), ensureTrailingSlash(preferredUrl));
                }
            }

            cached = {
                expiresAt: Date.now() + CACHE_TTL_MS,
                services
            };
            bootstrapCache.set(bootstrapUrl, cached);
        }

        return cached.services.get(tld) || null;
    }

    /**
     * Looks up the authoritative WHOIS server for a TLD via whois.iana.org.
     *
     * @param {string} tld
     * @param {Function} queryWhois$
     * @returns {Promise<string|null>}
     */
    async #lookupWhoisServer$(tld, queryWhois$) {
        const cached = whoisReferralCache.get(tld);
        if (cached && Date.now() < cached.expiresAt) {
            return cached.server;
        }

        const ianaResponse = await queryWhois$(IANA_WHOIS_SERVER, tld, this.#options.timeout);
        const referMatch = String(ianaResponse).match(/^refer\s*:\s*(\S+)/im);
        const server = referMatch ? referMatch[1].trim().toLowerCase() : null;

        if (server) {
            whoisReferralCache.set(tld, {
                expiresAt: Date.now() + CACHE_TTL_MS,
                server
            });
        }

        return server;
    }

    /**
     * Fetches and parses domain registration metadata, caching the result per instance.
     *
     * @returns {Promise<Object>}
     */
    async load$() {
        if (this.#loaded) {
            return this.#domainInfo;
        }

        this.#startTime = Date.now();
        const fetchJson$ = this.#options.fetchJson$ || defaultFetchJson$;
        const queryWhois$ = this.#options.queryWhois$ || defaultQueryWhois$;
        const tld = getTld(this.#domain);

        let info;
        if (this.#options.whoisServer && !this.#options.rdapServer) {
            const text = await queryWhois$(this.#options.whoisServer, this.#domain, this.#options.timeout);
            info = JsRdap.parseWhoisResponse(text, this.#domain);
        } else {
            const rdapBase = this.#options.rdapServer
                ? ensureTrailingSlash(this.#options.rdapServer)
                : await this.#lookupRdapServer$(tld, fetchJson$);

            if (rdapBase) {
                const lookupUrl = `${rdapBase}domain/${encodeURIComponent(this.#domain)}`;
                const { statusCode, json } = await fetchJson$(lookupUrl, this.#options.timeout, this.#options.maxRedirects);
                if (statusCode === 404 || !json) {
                    throw new Error(`Domain "${this.#domain}" was not found via RDAP (${lookupUrl}).`);
                }
                info = JsRdap.parseRdapResponse(json, this.#domain);
            } else {
                if (!this.#options.whoisFallback) {
                    throw new Error(`No RDAP server registered for TLD ".${tld}" and whoisFallback is disabled.`);
                }

                const whoisServer = await this.#lookupWhoisServer$(tld, queryWhois$);
                if (!whoisServer) {
                    throw new Error(`No RDAP or WHOIS referral server found for TLD ".${tld}".`);
                }

                const text = await queryWhois$(whoisServer, this.#domain, this.#options.timeout);
                info = JsRdap.parseWhoisResponse(text, this.#domain);
            }
        }

        this.#endTime = Date.now();
        this.#timings.total = this.#endTime - this.#startTime;
        this.#domainInfo = info;
        this.#loaded = true;
        return this.#domainInfo;
    }

    /**
     * @returns {Promise<Object>}
     */
    async getDomainInfo$() {
        return this.load$();
    }
}
