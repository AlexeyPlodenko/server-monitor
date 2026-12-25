import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasSecurityHeaders from './HasSecurityHeaders.js';

const BASE_GOOD_HEADERS = {
    'strict-transport-security': 'max-age=31536000; includeSubDomains',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    'referrer-policy': 'strict-origin-when-cross-origin'
};

describe('HasSecurityHeaders', () => {
    it('passes when default required security headers are present and valid', async () => {
        const validator = new HasSecurityHeaders();
        validator.setRequest({ getResponseHeaders$: async () => BASE_GOOD_HEADERS });
        assert.equal(await validator.isValid$(), true);
    });

    it('aggregates all missing/invalid default security headers into one error message', async () => {
        const validator = new HasSecurityHeaders({ minHstsMaxAge: 86400 });
        validator.setRequest({
            getResponseHeaders$: async () => ({
                'strict-transport-security': 'max-age=0',
                'x-content-type-options': 'wrong'
            })
        });

        assert.equal(await validator.isValid$(), false);
        const msg = await validator.errorMessage$();
        assert.match(msg, /max-age=0 is below minimum 86400/);
        assert.match(msg, /X-Content-Type-Options must be "nosniff"/);
        assert.match(msg, /clickjacking protection/);
        assert.match(msg, /missing Referrer-Policy/);
    });

    it('accepts CSP frame-ancestors as alternative to X-Frame-Options', async () => {
        const validator = new HasSecurityHeaders();
        validator.setRequest({
            getResponseHeaders$: async () => ({
                'strict-transport-security': ' max-age="3600"',
                'x-content-type-options': 'nosniff',
                'referrer-policy': 'no-referrer',
                'content-security-policy': "default-src 'self'; frame-ancestors 'none'"
            })
        });
        assert.equal(await validator.isValid$(), true);

        validator.setRequest({
            getResponseHeaders$: async () => ({
                'strict-transport-security': 'max-age=3600xyz',
                'x-content-type-options': 'nosniff',
                'referrer-policy': 'no-referrer',
                'content-security-policy': 'frame-ancestors *'
            })
        });
        assert.equal(await validator.isValid$(), false);
        const msg = await validator.errorMessage$();
        assert.match(msg, /missing max-age directive/);
        assert.match(msg, /clickjacking protection/);
    });

    it('supports opt-in CSP, Permissions-Policy, and forbidPoweredBy checks', async () => {
        const validator = new HasSecurityHeaders({
            contentSecurityPolicy: true,
            permissionsPolicy: true,
            forbidPoweredBy: true
        });
        validator.setRequest({
            getResponseHeaders$: async () => ({
                ...BASE_GOOD_HEADERS,
                'x-powered-by': 'Express'
            })
        });
        assert.equal(await validator.isValid$(), false);
        const msg = await validator.errorMessage$();
        assert.match(msg, /missing Content-Security-Policy/);
        assert.match(msg, /missing Permissions-Policy/);
        assert.match(msg, /forbidden X-Powered-By/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasSecurityHeaders({ minHstsMaxAge: -1 }), /minHstsMaxAge/);
        assert.throws(() => new HasSecurityHeaders({ minHstsMaxAge: 1.5 }), /minHstsMaxAge/);
    });
});
