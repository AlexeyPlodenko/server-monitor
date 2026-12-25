import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import IsValidFeed from './IsValidFeed.js';

const NOW_MS = Date.parse('2026-06-10T00:00:00.000Z');

const VALID_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
    <channel>
        <title>Example Blog</title>
        <link>https://example.com</link>
        <description>Latest updates</description>
        <item>
            <title>Post 1</title>
            <pubDate>Tue, 09 Jun 2026 12:00:00 GMT</pubDate>
        </item>
    </channel>
</rss>`;

const VALID_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
    <title>Example Feed</title>
    <id>urn:uuid:example</id>
    <updated>2026-06-09T10:00:00Z</updated>
    <entry>
        <title>Entry 1</title>
        <updated>2026-06-08T10:00:00Z</updated>
    </entry>
</feed>`;

describe('IsValidFeed', () => {
    it('validates RSS 2.0 and Atom 1.0 feeds with freshness checks', async () => {
        const rssV = new IsValidFeed({ feedType: 'rss', minItems: 1, maxAgeDays: 2, now: NOW_MS });
        rssV.setRequest({ getResponseText$: async () => VALID_RSS });
        assert.equal(await rssV.isValid$(), true);

        const atomV = new IsValidFeed({ feedType: 'atom', minItems: 1, maxAgeDays: 3, now: NOW_MS });
        atomV.setRequest({ getResponseText$: async () => VALID_ATOM });
        assert.equal(await atomV.isValid$(), true);
    });

    it('detects stale feeds, wrong feedType, missing item dates, and insufficient items', async () => {
        const stale = new IsValidFeed({ maxAgeDays: 0.2, now: NOW_MS });
        stale.setRequest({ getResponseText$: async () => VALID_RSS });
        assert.equal(await stale.isValid$(), false);
        assert.match(await stale.errorMessage$(), /stale/);

        const wrongType = new IsValidFeed({ feedType: 'atom' });
        wrongType.setRequest({ getResponseText$: async () => VALID_RSS });
        assert.equal(await wrongType.isValid$(), false);
        assert.match(await wrongType.errorMessage$(), /Feed type mismatch/);

        const tooFew = new IsValidFeed({ minItems: 3 });
        tooFew.setRequest({ getResponseText$: async () => VALID_ATOM });
        assert.equal(await tooFew.isValid$(), false);
        assert.match(await tooFew.errorMessage$(), /below minimum required 3/);

        const noDateRss = `<?xml version="1.0"?><rss><channel><title>T</title><link>https://a</link><description>D</description><item><title>X</title></item></channel></rss>`;
        const reqDate = new IsValidFeed({ requireItemDates: true });
        reqDate.setRequest({ getResponseText$: async () => noDateRss });
        assert.equal(await reqDate.isValid$(), false);
        assert.match(await reqDate.errorMessage$(), /missing a valid publication/);

        const maxAgeNoDate = new IsValidFeed({ maxAgeDays: 7, now: NOW_MS });
        maxAgeNoDate.setRequest({ getResponseText$: async () => noDateRss });
        assert.equal(await maxAgeNoDate.isValid$(), false);
        assert.match(await maxAgeNoDate.errorMessage$(), /Cannot check feed freshness/);
    });

    it('rejects malformed XML, missing required elements, and invalid constructor options', async () => {
        const badXml = new IsValidFeed().setRequest({ getResponseText$: async () => '<rss><channel>' });
        assert.equal(await badXml.isValid$(), false);
        assert.match(await badXml.errorMessage$(), /Invalid XML/);

        const missingDesc = new IsValidFeed().setRequest({
            getResponseText$: async () => '<rss><channel><title>T</title><link>https://a</link></channel></rss>'
        });
        assert.equal(await missingDesc.isValid$(), false);
        assert.match(await missingDesc.errorMessage$(), /<description>/);

        const wrongRoot = new IsValidFeed().setRequest({ getResponseText$: async () => '<urlset></urlset>' });
        assert.equal(await wrongRoot.isValid$(), false);
        assert.match(await wrongRoot.errorMessage$(), /<rss> or <feed>/);

        assert.throws(() => new IsValidFeed({ feedType: 'json' }), /feedType/);
        assert.throws(() => new IsValidFeed({ minItems: -1 }), /minItems/);
        assert.throws(() => new IsValidFeed({ maxAgeDays: 0 }), /maxAgeDays/);

        const badClock = new IsValidFeed({ maxAgeDays: 7, now: NaN }).setRequest({ getResponseText$: async () => VALID_RSS });
        await assert.rejects(async () => { await badClock.isValid$(); }, /finite timestamp/);

        const badAtomUpdated = new IsValidFeed().setRequest({
            getResponseText$: async () => '<feed><title>T</title><id>1</id><updated>1</updated></feed>'
        });
        assert.equal(await badAtomUpdated.isValid$(), false);
        assert.match(await badAtomUpdated.errorMessage$(), /not a valid date/);
    });
});
