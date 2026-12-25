import net from "node:net";
import util from "node:util";
import chalk from "chalk";
import {config} from "./config.js";

/**
 * @param {string} msg
 */
export function info(msg) {
    const output = [];
    if (config.logDateTime) output.push(formatDate(now()));
    output.push('INFO');
    output.push(chalk.blue(msg));

    console.log(...output);
}

/**
 * @param {string} msg
 */
export function error(msg) {
    const output = [];
    if (config.logDateTime) output.push(formatDate(now()));
    output.push('ERROR');
    output.push(chalk.red(msg));

    console.error(...output);
}

/**
 * @param {...*} args
 */
export function log(...args) {
    const output = [];
    if (config.logDateTime) output.push(formatDate(now()));
    output.push('LOG');

    console.log(...output, ...args);
}

/**
 * @param {...*} args
 */
export function d(...args) {
    console.trace('DUMP', ...args);
    process.exit(1);
}

/**
 * @returns {Date}
 */
export function now() {
    return new Date();
}

/**
 * @param {Date} date
 * @returns {string}
 */
export function formatDate(date) {
    const opt = {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false
    };

    const dtf = new Intl.DateTimeFormat('en-CA', opt);

    // 'en-CA' (English Canada) conveniently defaults to YYYY-MM-DD
    return dtf.format(date).replace(',', '');
}

/**
 * @param {object} obj
 * @returns {string}
 */
export function prettyPrintObject(obj) {
    return util.inspect(obj, { depth: null })
}

/**
 * Strips a trailing dot and lowercases a DNS hostname or nameserver.
 *
 * @param {*} value
 * @returns {string}
 */
export function normalizeHost(value) {
    return String(value ?? '').trim().replace(/\.$/, '').toLowerCase();
}

/**
 * Normalizes a domain status string into lowercase space-separated words
 * (e.g. "clientTransferProhibited" -> "client transfer prohibited").
 *
 * @param {*} status
 * @returns {string}
 */
export function normalizeDomainStatus(status) {
    return String(status ?? '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/[-_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/**
 * Resolves a clock option (Function, Date, or timestamp number) into finite epoch milliseconds.
 *
 * @param {Function|Date|number} nowOption
 * @param {string} [context='validator']
 * @returns {number}
 */
export function resolveNowMs(nowOption, context = 'validator') {
    const raw = typeof nowOption === 'function' ? nowOption() : nowOption;
    const ms = raw instanceof Date ? raw.getTime() : Number(raw);
    if (!Number.isFinite(ms)) {
        throw new Error(`${context} option "now" must resolve to a finite timestamp.`);
    }
    return ms;
}

/**
 * Extracts normalized TLS metadata from a Node.js TLSSocket.
 *
 * @param {Object} socket
 * @returns {{authorized: boolean, authorizationError: string|null, protocol: string|null, cipher: Object|null, certificate: Object|null}}
 */
export function extractTlsInfo(socket) {
    const peerCert = typeof socket.getPeerCertificate === 'function'
        ? socket.getPeerCertificate(true)
        : null;
    return {
        authorized: Boolean(socket.authorized),
        authorizationError: socket.authorizationError || null,
        protocol: typeof socket.getProtocol === 'function' ? socket.getProtocol() : null,
        cipher: typeof socket.getCipher === 'function' ? socket.getCipher() : null,
        certificate: peerCert && Object.keys(peerCert).length > 0 ? peerCert : null
    };
}

/**
 * Expands an IPv6 address (including IPv4-mapped forms like "::ffff:192.0.2.1")
 * into 8 zero-padded lowercase 4-hex-digit groups.
 *
 * @param {string} ip
 * @returns {string[]}
 */
export function expandIpv6Groups(ip) {
    if (net.isIP(ip) !== 6) {
        throw new Error(`Invalid IPv6 address: "${ip}".`);
    }

    const expandPart = (segment) => {
        if (!segment) return [];
        const tokens = segment.split(':').filter(Boolean);
        const groups = [];
        for (const token of tokens) {
            if (token.includes('.')) {
                const octets = token.split('.').map(Number);
                groups.push(((octets[0] << 8) | octets[1]).toString(16).padStart(4, '0'));
                groups.push(((octets[2] << 8) | octets[3]).toString(16).padStart(4, '0'));
            } else {
                groups.push(token.padStart(4, '0').toLowerCase());
            }
        }
        return groups;
    };

    const [left = '', right = ''] = ip.split('::');
    const leftGroups = expandPart(left);
    const rightGroups = expandPart(right);
    const missing = 8 - leftGroups.length - rightGroups.length;
    return [...leftGroups, ...Array(Math.max(0, missing)).fill('0000'), ...rightGroups];
}
