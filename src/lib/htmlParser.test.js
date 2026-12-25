import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    decodeHtmlEntities,
    extractCssUrls,
    extractTagContents,
    parseHtmlTags,
    parseSrcsetUrls,
    stripHtmlComments
} from './htmlParser.js';

describe('htmlParser', () => {
    it('decodes HTML entities and strips HTML comments', () => {
        assert.equal(decodeHtmlEntities('A &amp; B &quot;C&quot; &#39;D&#39; &lt;E&gt;'), 'A & B "C" \'D\' <E>');
        assert.equal(stripHtmlComments('<div><!-- secret <script src="http://x"></script> -->ok</div>'), '<div>ok</div>');
    });

    it('parses quoted, single-quoted, unquoted, and boolean attributes and skips script/style bodies', () => {
        const html = `
            <!DOCTYPE html>
            <!-- <meta name="robots" content="noindex"> -->
            <script src="/app.js" defer>const fake = '<img src="http://fake.test/a.png">';</script>
            <style>.bg { background: url("http://fake.test/bg.png"); } /* <a href="/fake"> */</style>
            <img src='/a.png?x=1&amp;y=2' alt="1 > 0" data-id=42>
            <a href="https://example.com" />
        `;

        const tags = parseHtmlTags(html);
        assert.deepEqual(
            tags.map((t) => t.tagName),
            ['script', 'style', 'img', 'a']
        );
        assert.equal(tags[0].attrs.src, '/app.js');
        assert.equal(tags[0].attrs.defer, '');
        assert.equal(tags[2].attrs.src, '/a.png?x=1&y=2');
        assert.equal(tags[2].attrs.alt, '1 > 0');
        assert.equal(tags[2].attrs['data-id'], '42');
        assert.equal(tags[3].selfClosing, true);
    });

    it('extracts tag contents ignoring comments', () => {
        const html = '<!-- <title>Ignored</title> --><title>My &amp; Page</title><STYLE>body{}</STYLE>';
        assert.deepEqual(extractTagContents(html, 'title'), ['My &amp; Page']);
        assert.deepEqual(extractTagContents(html, 'style'), ['body{}']);
    });

    it('extracts CSS url(...) values and srcset candidate URLs', () => {
        const css = 'background: url("http://a.test/1.png"), url(\'https://b.test/2.png\'), url(http://c.test/3.png);';
        assert.deepEqual(extractCssUrls(css), [
            'http://a.test/1.png',
            'https://b.test/2.png',
            'http://c.test/3.png'
        ]);

        const srcset = 'https://cdn.example.com/a-1x.png 1x, /img/a-2x.png 2x, /img/w800.jpg 800w';
        assert.deepEqual(parseSrcsetUrls(srcset), [
            'https://cdn.example.com/a-1x.png',
            '/img/a-2x.png',
            '/img/w800.jpg'
        ]);

        assert.deepEqual(parseSrcsetUrls('https://cdn.example.com/a.png,https://cdn.example.com/b.png'), [
            'https://cdn.example.com/a.png',
            'https://cdn.example.com/b.png'
        ]);
    });

    it('handles numeric entities, comments inside scripts, unquoted trailing slashes, and svg/script skipping in extractTagContents', () => {
        assert.equal(decodeHtmlEntities('A &#8211; B &#x27;C&#x27; &#38; D'), "A \u2013 B 'C' & D");

        const scriptCommentHtml = '<script>const a = "<!--";</script><meta name="robots" content="noindex"><script>const b = "-->";</script>';
        assert.deepEqual(
            parseHtmlTags(scriptCommentHtml).map((t) => t.tagName),
            ['script', 'meta', 'script']
        );

        const unquotedUrlHtml = '<link rel=canonical href=https://example.com/><a href=https://example.com/page/>Hi</a>';
        const unquotedTags = parseHtmlTags(unquotedUrlHtml);
        assert.equal(unquotedTags[0].attrs.href, 'https://example.com/');
        assert.equal(unquotedTags[0].selfClosing, false);
        assert.equal(unquotedTags[1].attrs.href, 'https://example.com/page/');

        const titleHtml = '<script>const s = "<title>Fake</title>";</script><svg><title>Icon</title></svg><title>Real</title>';
        assert.deepEqual(extractTagContents(titleHtml, 'title', { skipContainers: ['svg'] }), ['Real']);
    });
});
