import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import IsValidSecurityTxt from './IsValidSecurityTxt.js';

const NOW_MS = Date.parse('2026-06-01T00:00:00.000Z');

const VALID_SEC_TXT = `# Security contact
Contact: mailto:security@example.com
Contact: https://example.com/security-contact
Expires: 2026-09-01T00:00:00Z
Canonical: https://example.com/.well-known/security.txt
Encryption: openpgp4fpr:0123456789ABCDEF0123456789ABCDEF01234567
`;

describe('IsValidSecurityTxt', () => {
    it('passes for valid plain and OpenPGP clearsigned security.txt', async () => {
        const plain = new IsValidSecurityTxt({
            minDaysRemaining: 14,
            requireCanonical: true,
            requireEncryption: true,
            now: NOW_MS
        }).setRequest({ getResponseText$: async () => VALID_SEC_TXT });
        assert.equal(await plain.isValid$(), true);

        const signed = [
            '-----BEGIN PGP SIGNED MESSAGE-----',
            'Hash: SHA256',
            '',
            '- # comment',
            'Contact: mailto:sec@example.com',
            'Expires: 2026-10-01T12:00:00+02:00',
            '-----BEGIN PGP SIGNATURE-----',
            'iQIzBAEBCAAdFiEEsyntheticSignaturePlaceholderForUnitTest',
            '-----END PGP SIGNATURE-----'
        ].join('\n');

        const signedV = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({ getResponseText$: async () => signed });
        assert.equal(await signedV.isValid$(), true);
    });

    it('detects expired, expiring soon, missing/duplicate Expires, and invalid URIs', async () => {
        const soon = new IsValidSecurityTxt({ minDaysRemaining: 30, now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: mailto:a@b.com\nExpires: 2026-06-10T00:00:00Z'
        });
        assert.equal(await soon.isValid$(), false);
        assert.match(await soon.errorMessage$(), /expires in 9\.0 day\(s\)/);

        const expired = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: mailto:a@b.com\nExpires: 2026-05-20T00:00:00Z'
        });
        assert.equal(await expired.isValid$(), false);
        assert.match(await expired.errorMessage$(), /expired 12\.0 day\(s\) ago/);

        const dupExp = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: mailto:a@b.com\nExpires: 2026-09-01T00:00:00Z\nExpires: 2026-10-01T00:00:00Z'
        });
        assert.equal(await dupExp.isValid$(), false);
        assert.match(await dupExp.errorMessage$(), /multiple Expires/);

        const badTz = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: mailto:a@b.com\nExpires: 2026-09-01 00:00:00'
        });
        assert.equal(await badTz.isValid$(), false);
        assert.match(await badTz.errorMessage$(), /RFC 3339/);

        const badCanonical = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: mailto:a@b.com\nExpires: 2026-09-01T00:00:00Z\nCanonical: http://example.com/security.txt'
        });
        assert.equal(await badCanonical.isValid$(), false);
        assert.match(await badCanonical.errorMessage$(), /https:\/\//);

        const badContact = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: ftp://bad.example\nExpires: 2026-09-01T00:00:00Z'
        });
        assert.equal(await badContact.isValid$(), false);
        assert.match(await badContact.errorMessage$(), /invalid Contact URI/);
    });

    it('rejects HTML pages, empty files, missing required fields, and invalid constructor options', async () => {
        const htmlV = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({ getResponseText$: async () => '<html>404</html>' });
        assert.equal(await htmlV.isValid$(), false);
        assert.match(await htmlV.errorMessage$(), /HTML/);

        const missReq = new IsValidSecurityTxt({ requireCanonical: true, now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: tel:+371-20000000\nExpires: 2026-09-01T00:00:00Z'
        });
        assert.equal(await missReq.isValid$(), false);
        assert.match(await missReq.errorMessage$(), /Canonical/);

        assert.throws(() => new IsValidSecurityTxt({ minDaysRemaining: -1 }), /minDaysRemaining/);
    });

    it('safely handles prototype keys, leading blank lines before PGP, truncated PGP, and rolled-over dates', async () => {
        const protoKey = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'constructor: foo\nContact: mailto:a@b.com\nExpires: 2026-09-01T00:00:00Z'
        });
        assert.equal(await protoKey.isValid$(), true);

        const leadingBlankPgp = [
            '',
            '-----BEGIN PGP SIGNED MESSAGE-----',
            'Hash: SHA256',
            '',
            'Contact: mailto:sec@example.com',
            'Expires: 2026-10-01T00:00:00Z',
            '-----BEGIN PGP SIGNATURE-----',
            'syntheticSigData',
            '-----END PGP SIGNATURE-----'
        ].join('\n');
        assert.equal(
            await new IsValidSecurityTxt({ now: NOW_MS }).setRequest({ getResponseText$: async () => leadingBlankPgp }).isValid$(),
            true
        );

        const truncatedPgp = [
            '-----BEGIN PGP SIGNED MESSAGE-----',
            'Hash: SHA256',
            '',
            'Contact: mailto:sec@example.com',
            'Expires: 2026-10-01T00:00:00Z'
        ].join('\n');
        const truncV = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({ getResponseText$: async () => truncatedPgp });
        assert.equal(await truncV.isValid$(), false);
        assert.match(await truncV.errorMessage$(), /truncated OpenPGP/);

        const rolledOverDate = new IsValidSecurityTxt({ now: NOW_MS }).setRequest({
            getResponseText$: async () => 'Contact: mailto:a@b.com\nExpires: 2026-02-31T00:00:00Z'
        });
        assert.equal(await rolledOverDate.isValid$(), false);
        assert.match(await rolledOverDate.errorMessage$(), /not a valid date/);
    });
});
