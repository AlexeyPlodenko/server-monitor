import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasSeoMeta from './HasSeoMeta.js';

const GOOD_HTML = `<!DOCTYPE html>
<html>
<head>
    <title>Example Site &amp; Docs</title>
    <meta name="description" content="A concise description for search engines.">
    <link rel="canonical" href="https://example.com/docs">
    <meta property="og:title" content="Example Site">
    <meta property="og:description" content="OG description">
    <meta property="og:image" content="https://example.com/og.png">
</head>
<body><!-- <meta name="robots" content="noindex"> --></body>
</html>`;

function makeReq(html, headers = {}) {
    return {
        getResponseText$: async () => html,
        getResponseHeaders$: async () => headers
    };
}

describe('HasSeoMeta', () => {
    it('passes for valid HTML ignoring commented-out noindex directives', async () => {
        const v = new HasSeoMeta({
            minTitleLength: 5,
            maxTitleLength: 60,
            minDescriptionLength: 10,
            maxDescriptionLength: 160,
            requireCanonical: true,
            expectedCanonical: /^https:\/\/example\.com\/docs$/g,
            requireOpenGraph: true
        });
        v.setRequest(makeReq(GOOD_HTML));
        assert.equal(await v.isValid$(), true);
        assert.equal(await v.isValid$(), true);
    });

    it('detects noindex in meta robots, googlebot, and X-Robots-Tag header', async () => {
        const metaV = new HasSeoMeta().setRequest(makeReq(
            '<head><title>T</title><meta name="description" content="D"><meta name="robots" content="noindex, follow"></head>'
        ));
        assert.equal(await metaV.isValid$(), false);
        assert.match(await metaV.errorMessage$(), /meta name="robots"/);

        const headerV = new HasSeoMeta().setRequest(makeReq(GOOD_HTML, { 'x-robots-tag': 'googlebot: noindex' }));
        assert.equal(await headerV.isValid$(), false);
        assert.match(await headerV.errorMessage$(), /X-Robots-Tag/);

        const skipHeader = new HasSeoMeta({ checkRobotsHeader: false }).setRequest(
            makeReq(GOOD_HTML, { 'x-robots-tag': 'noindex' })
        );
        assert.equal(await skipHeader.isValid$(), true);

        const noneMeta = new HasSeoMeta().setRequest(makeReq(
            '<head><title>T</title><meta name="description" content="D"><meta name="robots" content="none"></head>'
        ));
        assert.equal(await noneMeta.isValid$(), false);
    });

    it('aggregates missing/invalid title, description, canonical, and Open Graph tags', async () => {
        const v = new HasSeoMeta({
            requireCanonical: true,
            requireOpenGraph: ['og:title', 'og:image']
        });
        v.setRequest(makeReq('<head><title></title><link rel="canonical" href="/relative"></head>'));
        assert.equal(await v.isValid$(), false);
        const msg = await v.errorMessage$();
        assert.match(msg, /<title>/);
        assert.match(msg, /meta name="description"/);
        assert.match(msg, /invalid canonical URL/);
        assert.match(msg, /og:title, og:image/);
    });

    it('enforces title and description length limits and expectedCanonical string', async () => {
        const v = new HasSeoMeta({
            minTitleLength: 30,
            maxDescriptionLength: 10,
            expectedCanonical: 'https://other.example/'
        });
        v.setRequest(makeReq(GOOD_HTML));
        assert.equal(await v.isValid$(), false);
        const msg = await v.errorMessage$();
        assert.match(msg, /<title> length/);
        assert.match(msg, /meta description length/);
        assert.match(msg, /canonical URL mismatch/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasSeoMeta({ minTitleLength: -1 }), /minTitleLength/);
        assert.throws(() => new HasSeoMeta({ minTitleLength: 20, maxTitleLength: 10 }), /cannot exceed/);
        assert.throws(() => new HasSeoMeta({ minDescriptionLength: 20, maxDescriptionLength: 10 }), /cannot exceed/);
        assert.throws(() => new HasSeoMeta({ expectedCanonical: 123 }), /expectedCanonical/);
        assert.throws(() => new HasSeoMeta({ requireOpenGraph: [] }), /empty array/);
        assert.throws(() => new HasSeoMeta({ requireOpenGraph: 'og:title' }), /boolean or an array/);
    });
});
