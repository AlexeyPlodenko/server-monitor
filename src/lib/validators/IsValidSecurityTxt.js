import AbstractValidator from './AbstractValidator.js';
import { resolveNowMs } from '../helpers.js';
import { looksLikeHtml } from '../htmlParser.js';

const MS_PER_DAY = 86400000;
const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/i;
const PGP_HEADER = '-----BEGIN PGP SIGNED MESSAGE-----';
const PGP_SIG_HEADER = '-----BEGIN PGP SIGNATURE-----';
const PGP_SIG_FOOTER = '-----END PGP SIGNATURE-----';

const HTTPS_ONLY_FIELDS = new Set(['canonical', 'policy', 'hiring', 'acknowledgments', 'csaf']);

/**
 * Unwraps an OpenPGP clearsigned message per RFC 4880, returning the inner body text
 * or null if the PGP envelope is malformed/truncated.
 *
 * @param {string} text
 * @returns {{ ok: boolean, body: string, error?: string }}
 */
function unwrapPgpClearsign(text) {
    const rawLines = text.split(/\r?\n/);
    let headerIdx = -1;

    for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i].trim();
        if (line === '') continue;
        if (line === PGP_HEADER) {
            headerIdx = i;
        }
        break;
    }

    if (headerIdx === -1) {
        return { ok: true, body: text };
    }

    let startIdx = -1;
    let sigStartIdx = -1;
    let sigEndIdx = -1;

    for (let i = headerIdx + 1; i < rawLines.length; i++) {
        const trimmed = rawLines[i].trim();
        if (startIdx === -1) {
            if (trimmed === '') {
                startIdx = i + 1;
            }
            continue;
        }
        if (sigStartIdx === -1) {
            if (trimmed === PGP_SIG_HEADER) {
                sigStartIdx = i;
            }
            continue;
        }
        if (trimmed === PGP_SIG_FOOTER) {
            sigEndIdx = i;
            break;
        }
    }

    if (startIdx === -1 || sigStartIdx === -1 || sigEndIdx === -1) {
        return { ok: false, body: '', error: 'Invalid security.txt: malformed or truncated OpenPGP clearsigned envelope.' };
    }

    const body = rawLines
        .slice(startIdx, sigStartIdx)
        .map((line) => (line.startsWith('- ') ? line.slice(2) : line))
        .join('\n');

    return { ok: true, body };
}

/**
 * Validates an RFC 3339 timestamp strictly without silent calendar rollover
 * (e.g. rejects "2026-02-31T00:00:00Z").
 *
 * @param {string} raw
 * @returns {number|null}
 */
function parseStrictRfc3339Ms(raw) {
    const match = raw.match(RFC3339_RE);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);

    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
        return null;
    }

    const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
        check.getUTCFullYear() !== year
        || check.getUTCMonth() !== month - 1
        || check.getUTCDate() !== day
    ) {
        return null;
    }

    if (match[7]) {
        const tzHour = Number(match[8]);
        const tzMin = Number(match[9]);
        if (tzHour > 23 || tzMin > 59) return null;
    }

    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Checks whether a Contact directive value is a valid mailto:, https://, or tel: URI.
 *
 * @param {string} value
 * @returns {boolean}
 */
function isValidContactUri(value) {
    if (/^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(value)) {
        return true;
    }
    if (/^tel:[+\d().\-\s]+$/i.test(value)) {
        return true;
    }
    if (/^https:\/\//i.test(value)) {
        try {
            new URL(value);
            return true;
        } catch {
            return false;
        }
    }
    return false;
}

/**
 * Checks whether an Encryption directive value is a valid https://, openpgp4fpr:, or dns: URI.
 *
 * @param {string} value
 * @returns {boolean}
 */
function isValidEncryptionUri(value) {
    if (/^openpgp4fpr:[a-f0-9]{16,}$/i.test(value)) {
        return true;
    }
    if (/^dns:\S+/i.test(value)) {
        return true;
    }
    if (/^https:\/\//i.test(value)) {
        try {
            new URL(value);
            return true;
        } catch {
            return false;
        }
    }
    return false;
}

export default class IsValidSecurityTxt extends AbstractValidator {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {number} [options.minDaysRemaining=14]
     * @param {boolean} [options.requireCanonical=false]
     * @param {boolean} [options.requireEncryption=false]
     * @param {Function|Date|number} [options.now]
     */
    constructor(options = {}) {
        super();

        const minDaysRemaining = options.minDaysRemaining !== undefined ? options.minDaysRemaining : 14;
        if (typeof minDaysRemaining !== 'number' || !Number.isFinite(minDaysRemaining) || minDaysRemaining < 0) {
            throw new Error('IsValidSecurityTxt option "minDaysRemaining" must be a non-negative finite number.');
        }

        this.#options = {
            minDaysRemaining,
            requireCanonical: options.requireCanonical ?? false,
            requireEncryption: options.requireEncryption ?? false,
            now: options.now !== undefined ? options.now : () => Date.now()
        };
    }

    /**
     * Validates RFC 9116 security.txt content (plain or OpenPGP clearsigned).
     *
     * @param {string} securityTxt
     * @param {Object} [options={}]
     * @param {number} [options.minDaysRemaining=14]
     * @param {boolean} [options.requireCanonical=false]
     * @param {boolean} [options.requireEncryption=false]
     * @param {Function|Date|number} [options.now]
     * @returns {{ valid: boolean, fields?: Record<string, string[]>, expiresAt?: string, error?: string }}
     */
    static parseSecurityTxt(securityTxt, options = {}) {
        if (typeof securityTxt !== 'string') {
            return { valid: false, error: 'security.txt content is not a string.' };
        }

        const trimmed = securityTxt.trim();
        if (trimmed.length === 0) {
            return { valid: false, error: 'security.txt content is empty.' };
        }

        if (looksLikeHtml(trimmed)) {
            return { valid: false, error: 'Invalid security.txt: content appears to be HTML rather than plain text.' };
        }

        const minDaysRemaining = options.minDaysRemaining !== undefined ? options.minDaysRemaining : 14;
        const requireCanonical = options.requireCanonical ?? false;
        const requireEncryption = options.requireEncryption ?? false;
        const nowMs = options.now !== undefined
            ? resolveNowMs(options.now, 'IsValidSecurityTxt')
            : Date.now();

        const unwrapped = unwrapPgpClearsign(securityTxt);
        if (!unwrapped.ok) {
            return { valid: false, error: unwrapped.error };
        }

        const lines = unwrapped.body.split(/\r?\n/);
        const fields = Object.create(null);

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line.length === 0 || line.startsWith('#')) {
                continue;
            }

            const colonIdx = line.indexOf(':');
            if (colonIdx === -1) {
                return { valid: false, error: `Invalid security.txt: line ${i + 1} "${line}" missing ":" separator.` };
            }

            const key = line.slice(0, colonIdx).trim().toLowerCase();
            const value = line.slice(colonIdx + 1).trim();

            if (!/^[a-z0-9-]+$/i.test(key) || value.length === 0) {
                return { valid: false, error: `Invalid security.txt: malformed field on line ${i + 1} "${line}".` };
            }

            if (!fields[key]) {
                fields[key] = [];
            }
            fields[key].push(value);
        }

        // Required Contact field(s)
        const contacts = fields.contact || [];
        if (contacts.length === 0) {
            return { valid: false, error: 'Invalid security.txt: missing required Contact field.' };
        }
        for (const contact of contacts) {
            if (!isValidContactUri(contact)) {
                return { valid: false, error: `Invalid security.txt: invalid Contact URI "${contact}" (expected mailto:, https://, or tel:).` };
            }
        }

        // Required single Expires field (RFC 3339 with timezone)
        const expiresList = fields.expires || [];
        if (expiresList.length === 0) {
            return { valid: false, error: 'Invalid security.txt: missing required Expires field.' };
        }
        if (expiresList.length > 1) {
            return { valid: false, error: 'Invalid security.txt: multiple Expires fields found (RFC 9116 allows only one).' };
        }

        const expiresRaw = expiresList[0];
        if (!RFC3339_RE.test(expiresRaw)) {
            return { valid: false, error: `Invalid security.txt: Expires "${expiresRaw}" must be an ISO 8601 / RFC 3339 timestamp with timezone.` };
        }

        const expiresMs = parseStrictRfc3339Ms(expiresRaw);
        if (expiresMs === null) {
            return { valid: false, error: `Invalid security.txt: Expires "${expiresRaw}" is not a valid date.` };
        }

        if (expiresMs <= nowMs) {
            const expiredDays = ((nowMs - expiresMs) / MS_PER_DAY).toFixed(1);
            return { valid: false, error: `security.txt expired ${expiredDays} day(s) ago (on ${new Date(expiresMs).toISOString()}).` };
        }

        const daysRemaining = (expiresMs - nowMs) / MS_PER_DAY;
        if (daysRemaining < minDaysRemaining) {
            return { valid: false, error: `security.txt expires in ${daysRemaining.toFixed(1)} day(s) (minimum required: ${minDaysRemaining}, expires ${new Date(expiresMs).toISOString()}).` };
        }

        // Optional HTTPS-only fields
        for (const [key, values] of Object.entries(fields)) {
            if (HTTPS_ONLY_FIELDS.has(key)) {
                for (const value of values) {
                    let valid = /^https:\/\//i.test(value);
                    if (valid) {
                        try {
                            new URL(value);
                        } catch {
                            valid = false;
                        }
                    }
                    if (!valid) {
                        return { valid: false, error: `Invalid security.txt: "${key}" value "${value}" must be a valid https:// URL.` };
                    }
                }
            }
        }

        // Optional Encryption field
        for (const enc of fields.encryption || []) {
            if (!isValidEncryptionUri(enc)) {
                return { valid: false, error: `Invalid security.txt: invalid Encryption URI "${enc}" (expected https://, openpgp4fpr:, or dns:).` };
            }
        }

        if (requireCanonical && (!fields.canonical || fields.canonical.length === 0)) {
            return { valid: false, error: 'Invalid security.txt: missing required Canonical field.' };
        }

        if (requireEncryption && (!fields.encryption || fields.encryption.length === 0)) {
            return { valid: false, error: 'Invalid security.txt: missing required Encryption field.' };
        }

        return {
            valid: true,
            fields,
            expiresAt: new Date(expiresMs).toISOString()
        };
    }

    /**
     * @returns {Promise<string>}
     */
    async getValue$() {
        return this.getRequest().getResponseText$();
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const text = await this.getValue$();
        const result = IsValidSecurityTxt.parseSecurityTxt(text, this.#options);

        if (!result.valid) {
            this.#errorMessage = result.error;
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
