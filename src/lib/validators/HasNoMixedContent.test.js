import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import HasNoMixedContent from './HasNoMixedContent.js';

function makeReq(url, html) {
    return {
        getUrl: () => url,
        getResponseText$: async () => html
    };
}

describe('HasNoMixedContent', () => {
    it('passes for clean HTTPS pages and ignores <a> links, comments, relative, and protocol-relative URLs', async () => {
        const html = `
            <!-- <script src="http://ignored.test/c.js"></script> -->
            <a href="http://external.example">Link</a>
            <link rel="canonical" href="http://example.com/">
            <img src="https://cdn.example.com/a.png">
            <img src="//cdn.example.com/b.png">
            <img src="/local/c.png">
            <img src="data:image/png;base64,abc">
            <script src="https://example.com/app.js"></script>
        `;
        const v = new HasNoMixedContent().setRequest(makeReq('https://example.com/', html));
        assert.equal(await v.isValid$(), true);
    });

    it('detects active and passive mixed content including srcset, poster, inline style, and <style> blocks', async () => {
        const html = `
            <script src="http://cdn.test/a.js"></script>
            <iframe src="http://cdn.test/frame.html"></iframe>
            <link rel="stylesheet" href="http://cdn.test/site.css">
            <img src="http://cdn.test/img.png" srcset="http://cdn.test/img2x.png 2x">
            <video poster="http://cdn.test/poster.jpg"></video>
            <div style="background:url('http://cdn.test/bg.png')"></div>
            <style>.hero{background-image:url(http://cdn.test/hero.webp)}</style>
        `;
        const v = new HasNoMixedContent().setRequest(makeReq('https://example.com/', html));
        assert.equal(await v.isValid$(), false);
        const msg = await v.errorMessage$();
        assert.match(msg, /http:\/\/cdn\.test\/a\.js \[script\]/);
        assert.match(msg, /http:\/\/cdn\.test\/frame\.html \[iframe\]/);
        assert.match(msg, /http:\/\/cdn\.test\/site\.css \[link:stylesheet\]/);
        assert.match(msg, /http:\/\/cdn\.test\/img\.png \[img\]/);
        assert.match(msg, /http:\/\/cdn\.test\/img2x\.png \[img:srcset\]/);
        assert.match(msg, /http:\/\/cdn\.test\/poster\.jpg \[video:poster\]/);
        assert.match(msg, /http:\/\/cdn\.test\/bg\.png \[div:style\]/);
        assert.match(msg, /http:\/\/cdn\.test\/hero\.webp \[style\]/);
    });

    it('supports checkActiveOnly, onlyOnHttps, ignorePatterns (resetting /g), and maxReported truncation', async () => {
        const passiveHtml = '<img src="http://cdn.test/a.png">';
        const activeOnly = new HasNoMixedContent({ checkActiveOnly: true }).setRequest(makeReq('https://example.com/', passiveHtml));
        assert.equal(await activeOnly.isValid$(), true);

        const httpSkip = new HasNoMixedContent().setRequest(makeReq('http://example.com/', '<script src="http://cdn.test/a.js"></script>'));
        assert.equal(await httpSkip.isValid$(), true);

        const httpForce = new HasNoMixedContent({ onlyOnHttps: false }).setRequest(makeReq('http://example.com/', '<script src="http://cdn.test/a.js"></script>'));
        assert.equal(await httpForce.isValid$(), false);

        const ignored = new HasNoMixedContent({ ignorePatterns: [/^http:\/\/cdn\.test\//g] }).setRequest(makeReq('https://example.com/', passiveHtml));
        assert.equal(await ignored.isValid$(), true);
        assert.equal(await ignored.isValid$(), true);

        const truncated = new HasNoMixedContent({ maxReported: 2 }).setRequest(makeReq(
            'https://example.com/',
            '<img src="http://1.test/a"><img src="http://2.test/b"><img src="http://3.test/c">'
        ));
        assert.equal(await truncated.isValid$(), false);
        assert.match(await truncated.errorMessage$(), /\(\+1 more\)/);
    });

    it('validates constructor options strictly', () => {
        assert.throws(() => new HasNoMixedContent({ ignorePatterns: 'http://' }), /array of RegExp/);
        assert.throws(() => new HasNoMixedContent({ ignorePatterns: ['bad'] }), /RegExp/);
        assert.throws(() => new HasNoMixedContent({ maxReported: 0 }), /positive integer/);
    });
});
