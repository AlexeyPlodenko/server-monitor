import crypto from 'node:crypto';
import net from 'node:net';
import { expandIpv6Groups } from '../lib/helpers.js';

/**
 * Encodes a DER length field.
 *
 * @param {number} length
 * @returns {Buffer}
 */
function encodeLength(length) {
    if (length < 0x80) {
        return Buffer.from([length]);
    }
    const bytes = [];
    let remaining = length;
    while (remaining > 0) {
        bytes.unshift(remaining & 0xff);
        remaining >>>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/**
 * Wraps content bytes in an ASN.1 DER TLV structure.
 *
 * @param {number} tag
 * @param {Buffer|Buffer[]} content
 * @returns {Buffer}
 */
function der(tag, content) {
    const body = Array.isArray(content) ? Buffer.concat(content) : content;
    return Buffer.concat([Buffer.from([tag]), encodeLength(body.length), body]);
}

const seq = (items) => der(0x30, items);
const set = (items) => der(0x31, items);
const octetString = (buf) => der(0x04, buf);
const utf8String = (str) => der(0x0c, Buffer.from(str, 'utf8'));
const bitString = (buf) => der(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
const derNull = () => Buffer.from([0x05, 0x00]);
const derBoolean = (val) => der(0x01, Buffer.from([val ? 0xff : 0x00]));
const contextTag = (num, content) => der(0xa0 | num, content);

/**
 * Encodes a non-negative integer buffer as a DER INTEGER.
 *
 * @param {Buffer} buf
 * @returns {Buffer}
 */
function derInteger(buf) {
    let start = 0;
    while (start < buf.length - 1 && buf[start] === 0) {
        start++;
    }
    let slice = buf.subarray(start);
    if (slice[0] & 0x80) {
        slice = Buffer.concat([Buffer.from([0x00]), slice]);
    }
    return der(0x02, slice);
}

/**
 * Encodes a dotted OID string into DER OBJECT IDENTIFIER bytes.
 *
 * @param {string} oid
 * @returns {Buffer}
 */
function derOid(oid) {
    const parts = oid.split('.').map(Number);
    const bytes = [parts[0] * 40 + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let value = parts[i];
        const stack = [value & 0x7f];
        value >>>= 7;
        while (value > 0) {
            stack.unshift((value & 0x7f) | 0x80);
            value >>>= 7;
        }
        bytes.push(...stack);
    }
    return der(0x06, Buffer.from(bytes));
}

/**
 * Encodes a Date as ASN.1 UTCTime (1950–2049) or GeneralizedTime.
 *
 * @param {Date} date
 * @returns {Buffer}
 */
function derTime(date) {
    const year = date.getUTCFullYear();
    const pad = (n) => String(n).padStart(2, '0');
    const tail = `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
    if (year >= 1950 && year <= 2049) {
        return der(0x17, Buffer.from(`${pad(year % 100)}${tail}`, 'ascii'));
    }
    return der(0x18, Buffer.from(`${String(year).padStart(4, '0')}${tail}`, 'ascii'));
}

/**
 * Encodes an IPv4 or IPv6 address into raw network byte order.
 *
 * @param {string} ip
 * @returns {Buffer}
 */
function ipToBuffer(ip) {
    const family = net.isIP(ip);
    if (family === 4) {
        return Buffer.from(ip.split('.').map(Number));
    }
    if (family === 6) {
        const groups = expandIpv6Groups(ip);
        const buf = Buffer.alloc(16);
        for (let i = 0; i < 8; i++) {
            buf.writeUInt16BE(parseInt(groups[i], 16), i * 2);
        }
        return buf;
    }
    throw new Error(`Invalid IP address for certificate SAN: "${ip}"`);
}

/**
 * Converts DER bytes into a PEM-encoded block.
 *
 * @param {string} label
 * @param {Buffer} buffer
 * @returns {string}
 */
function toPem(label, buffer) {
    const b64 = buffer.toString('base64');
    const lines = b64.match(/.{1,64}/g) || [];
    return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/**
 * Generates an ephemeral X.509v3 self-signed RSA certificate and private key in memory.
 * Intended strictly for offline unit tests (no hardcoded keys or certificates).
 *
 * @param {Object} [options]
 * @param {string} [options.commonName='localhost']
 * @param {string[]} [options.dnsNames=['localhost']]
 * @param {string[]} [options.ipAddresses=['127.0.0.1']]
 * @param {Date} [options.validFrom]
 * @param {Date} [options.validTo]
 * @returns {{ keyPem: string, certPem: string }}
 */
export function createEphemeralSelfSignedCert({
    commonName = 'localhost',
    dnsNames = ['localhost'],
    ipAddresses = ['127.0.0.1'],
    validFrom = new Date(Date.now() - 86400000),
    validTo = new Date(Date.now() + 90 * 86400000)
} = {}) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048
    });

    const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
    const sigAlg = seq([derOid('1.2.840.113549.1.1.11'), derNull()]); // sha256WithRSAEncryption

    const serialBytes = crypto.randomBytes(16);
    serialBytes[0] &= 0x7f;
    if (serialBytes[0] === 0) {
        serialBytes[0] = 0x01;
    }

    const rdnCn = seq([
        set([
            seq([derOid('2.5.4.3'), utf8String(commonName)])
        ])
    ]);

    const sanEntries = [
        ...dnsNames.map((dnsName) => der(0x82, Buffer.from(dnsName, 'ascii'))),
        ...ipAddresses.map((ip) => der(0x87, ipToBuffer(ip)))
    ];

    const extensionsList = [
        seq([
            derOid('2.5.29.19'), // basicConstraints
            derBoolean(true),
            octetString(seq([derBoolean(true)])) // CA:TRUE
        ])
    ];

    if (sanEntries.length > 0) {
        extensionsList.push(seq([
            derOid('2.5.29.17'), // subjectAltName
            octetString(seq(sanEntries))
        ]));
    }

    const tbsCert = seq([
        contextTag(0, derInteger(Buffer.from([0x02]))), // version v3
        derInteger(serialBytes),
        sigAlg,
        rdnCn, // issuer
        seq([derTime(validFrom), derTime(validTo)]), // validity
        rdnCn, // subject
        spkiDer,
        contextTag(3, seq(extensionsList))
    ]);

    const signature = crypto.sign('sha256', tbsCert, privateKey);
    const certDer = seq([tbsCert, sigAlg, bitString(signature)]);

    return {
        keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        certPem: toPem('CERTIFICATE', certDer)
    };
}
