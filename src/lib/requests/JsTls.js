import net from 'node:net';
import tls from 'node:tls';
import { extractTlsInfo } from '../helpers.js';

const DEFAULT_PORTS = {
    'https:': 443,
    'tls:': 443,
    'smtps:': 465,
    'imaps:': 993,
    'pop3s:': 995,
    'ldaps:': 636,
    'ftps:': 990
};

/**
 * Parses a TLS target string (URL with scheme or bare host[:port]) into hostname and port.
 *
 * @param {string} target
 * @returns {{ hostname: string, port: number }}
 */
function parseTlsTarget(target) {
    if (!target || typeof target !== 'string') {
        throw new Error('JsTls requires a non-empty target URL or hostname.');
    }

    const trimmed = target.trim();
    const withScheme = trimmed.includes('://')
        ? trimmed
        : (net.isIP(trimmed) === 6 ? `tls://[${trimmed}]` : `tls://${trimmed}`);
    const parsed = new URL(withScheme);

    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!hostname) {
        throw new Error(`Invalid TLS target "${target}": missing hostname.`);
    }

    const port = parsed.port
        ? Number(parsed.port)
        : (DEFAULT_PORTS[parsed.protocol] || 443);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid TLS port "${parsed.port}" in target "${target}".`);
    }

    return { hostname, port };
}

/**
 * JsTls performs a direct TLS handshake using node:tls and captures peer certificate
 * and protocol metadata without sending an HTTP request. Supports HTTPS and arbitrary
 * TLS endpoints (e.g. tls://host:port, smtps://mail.example.com:465, imaps://...).
 */
export default class JsTls {
    #url;
    #hostname;
    #port;
    #options = {};
    #ip = null;
    #startTime = null;
    #endTime = null;
    #loaded = false;
    #tlsInfo = null;

    #timings = {
        dnsLookup: null,
        tcpConnection: null,
        tlsHandshake: null,
        total: null
    };

    /**
     * @param {string} url
     * @param {Object|string} [options={}]
     */
    constructor(url, options = {}) {
        const { hostname, port } = parseTlsTarget(url);
        this.#url = url;
        this.#hostname = hostname;
        this.#port = port;

        if (typeof options === 'string') {
            this.#options = { ip: options };
            this.#ip = options;
        } else if (options && typeof options === 'object') {
            this.#options = { ...options };
            this.#ip = options.ip || null;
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
     * @returns {number}
     */
    getPort() {
        return this.#port;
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
     * @returns {{dnsLookup: number|null, tcpConnection: number|null, tlsHandshake: number|null, total: number|null}}
     */
    getTimings() {
        return this.#timings;
    }

    /**
     * Performs the TLS handshake and caches certificate/protocol details.
     *
     * @returns {Promise<{authorized: boolean, authorizationError: string|null, protocol: string|null, cipher: Object|null, certificate: Object|null}>}
     */
    async load$() {
        if (this.#loaded) {
            return this.#tlsInfo;
        }

        this.#startTime = Date.now();
        const { ip: _ip, timeout, servername: explicitServername, ...tlsOptions } = this.#options;
        const effectiveTimeout = timeout || 15000;
        const servername = explicitServername !== undefined
            ? (explicitServername || undefined)
            : (net.isIP(this.#hostname) ? undefined : this.#hostname);

        const connectOptions = {
            rejectUnauthorized: true,
            ...tlsOptions,
            host: this.#ip || this.#hostname,
            port: this.#port,
            ...(servername !== undefined ? { servername } : {})
        };

        this.#tlsInfo = await new Promise((resolve, reject) => {
            let settled = false;
            const socket = tls.connect(connectOptions);

            const finishError = (err) => {
                if (settled) return;
                settled = true;
                socket.destroy();
                reject(err);
            };

            socket.setTimeout(effectiveTimeout);

            socket.on('lookup', () => {
                this.#timings.dnsLookup = Date.now() - this.#startTime;
            });

            socket.on('connect', () => {
                this.#timings.tcpConnection = Date.now() - this.#startTime - (this.#timings.dnsLookup || 0);
            });

            socket.on('secureConnect', () => {
                if (settled) return;
                settled = true;
                this.#endTime = Date.now();
                this.#timings.tlsHandshake = this.#endTime - this.#startTime - (this.#timings.dnsLookup || 0) - (this.#timings.tcpConnection || 0);
                this.#timings.total = this.#endTime - this.#startTime;

                const info = extractTlsInfo(socket);

                socket.end();
                resolve(info);
            });

            socket.on('timeout', () => {
                finishError(new Error('TLS connection timed out'));
            });

            socket.on('close', () => {
                if (!settled) {
                    finishError(new Error('TLS connection closed before handshake completed'));
                }
            });

            socket.on('error', (err) => {
                finishError(err);
            });
        });

        this.#loaded = true;
        return this.#tlsInfo;
    }

    /**
     * @returns {Promise<{authorized: boolean, authorizationError: string|null, protocol: string|null, cipher: Object|null, certificate: Object|null}>}
     */
    async getTlsInfo$() {
        return this.load$();
    }

    /**
     * @returns {Promise<number>}
     */
    async getLoadTimeMs$() {
        await this.load$();
        return this.#endTime - this.#startTime;
    }
}
