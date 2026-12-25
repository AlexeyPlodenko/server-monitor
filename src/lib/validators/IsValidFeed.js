import IsValidXml from './IsValidXml.js';
import IsValidSitemapXml from './IsValidSitemapXml.js';
import { resolveNowMs } from '../helpers.js';

const MS_PER_DAY = 86400000;
const VALID_FEED_TYPES = new Set(['any', 'rss', 'atom']);

/**
 * Finds the first direct child matching a tag name (case-insensitive).
 *
 * @param {{ children: Array }} node
 * @param {string} name
 * @returns {{ name: string, text: string, children: Array }|undefined}
 */
function findChild(node, name) {
    const lower = name.toLowerCase();
    return node.children.find((child) => child.name.toLowerCase() === lower);
}

/**
 * Finds all direct children matching a tag name (case-insensitive).
 *
 * @param {{ children: Array }} node
 * @param {string} name
 * @returns {Array<{ name: string, text: string, children: Array }>}
 */
function findChildren(node, name) {
    const lower = name.toLowerCase();
    return node.children.filter((child) => child.name.toLowerCase() === lower);
}

/**
 * Parses a date string into epoch ms, rejecting purely numeric bogus strings (e.g. "1").
 *
 * @param {string|undefined} raw
 * @returns {number|null}
 */
function parseDateMs(raw) {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) return null;
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Returns the maximum numeric timestamp in an array without risking spread stack overflow.
 *
 * @param {Array<{ dateMs: number|null }>} items
 * @returns {number|null}
 */
function findLatestDateMs(items) {
    let latest = null;
    for (const item of items) {
        if (item.dateMs !== null && (latest === null || item.dateMs > latest)) {
            latest = item.dateMs;
        }
    }
    return latest;
}

export default class IsValidFeed extends IsValidXml {
    #options;
    #errorMessage = '';

    /**
     * @param {Object} [options={}]
     * @param {'any'|'rss'|'atom'} [options.feedType='any']
     * @param {number} [options.minItems=1]
     * @param {number|null} [options.maxAgeDays=null]
     * @param {boolean} [options.requireItemDates=false]
     * @param {Function|Date|number} [options.now]
     */
    constructor(options = {}) {
        super();

        const feedType = options.feedType ?? 'any';
        if (!VALID_FEED_TYPES.has(feedType)) {
            throw new Error(`IsValidFeed option "feedType" must be one of "any", "rss", "atom", got "${feedType}".`);
        }

        const minItems = options.minItems !== undefined ? options.minItems : 1;
        if (!Number.isInteger(minItems) || minItems < 0) {
            throw new Error('IsValidFeed option "minItems" must be a non-negative integer.');
        }

        const maxAgeDays = options.maxAgeDays !== undefined ? options.maxAgeDays : null;
        if (maxAgeDays !== null && (typeof maxAgeDays !== 'number' || !Number.isFinite(maxAgeDays) || maxAgeDays <= 0)) {
            throw new Error('IsValidFeed option "maxAgeDays" must be a positive finite number or null.');
        }

        this.#options = {
            feedType,
            minItems,
            maxAgeDays,
            requireItemDates: options.requireItemDates ?? false,
            now: options.now !== undefined ? options.now : () => Date.now()
        };
    }

    /**
     * Validates RSS 2.0 or Atom 1.0 feed structure and extracts item timestamps.
     *
     * @param {string} xmlText
     * @returns {{ valid: boolean, feedType?: 'rss'|'atom', items?: Array<{ title: string, dateMs: number|null }>, latestDateMs?: number|null, error?: string }}
     */
    static parseFeed(xmlText) {
        const root = IsValidSitemapXml.buildXmlTree(xmlText);
        if (!root) {
            return { valid: false, error: 'Invalid feed XML: unable to parse root element.' };
        }

        const rootName = root.name.toLowerCase();

        if (rootName === 'rss') {
            const channel = findChild(root, 'channel');
            if (!channel) {
                return { valid: false, error: 'Invalid RSS feed: missing required <channel> element.' };
            }

            for (const required of ['title', 'link', 'description']) {
                const node = findChild(channel, required);
                if (!node || !node.text.trim()) {
                    return { valid: false, error: `Invalid RSS feed: <channel> missing required non-empty <${required}> element.` };
                }
            }

            const items = findChildren(channel, 'item').map((itemNode) => {
                const titleNode = findChild(itemNode, 'title');
                const pubDateNode = findChild(itemNode, 'pubDate') || findChild(itemNode, 'dc:date');
                return {
                    title: titleNode ? titleNode.text.trim() : '',
                    dateMs: pubDateNode ? parseDateMs(pubDateNode.text) : null
                };
            });

            const latestDateMs = findLatestDateMs(items);

            return { valid: true, feedType: 'rss', items, latestDateMs };
        }

        if (rootName === 'feed') {
            for (const required of ['title', 'id', 'updated']) {
                const node = findChild(root, required);
                if (!node || !node.text.trim()) {
                    return { valid: false, error: `Invalid Atom feed: <feed> missing required non-empty <${required}> element.` };
                }
            }
            const feedUpdatedNode = findChild(root, 'updated');
            if (parseDateMs(feedUpdatedNode.text) === null) {
                return { valid: false, error: `Invalid Atom feed: <feed><updated> value "${feedUpdatedNode.text.trim()}" is not a valid date.` };
            }

            const items = findChildren(root, 'entry').map((entryNode) => {
                const titleNode = findChild(entryNode, 'title');
                const dateNode = findChild(entryNode, 'updated') || findChild(entryNode, 'published');
                return {
                    title: titleNode ? titleNode.text.trim() : '',
                    dateMs: dateNode ? parseDateMs(dateNode.text) : null
                };
            });

            const latestDateMs = findLatestDateMs(items);

            return { valid: true, feedType: 'atom', items, latestDateMs };
        }

        return {
            valid: false,
            error: `Invalid feed XML: root element must be <rss> or <feed>, got <${root.name}>.`
        };
    }

    /**
     * @returns {Promise<boolean>}
     */
    async isValid$() {
        this.#errorMessage = '';
        const parentValid = await super.isValid$();
        if (!parentValid) {
            this.#errorMessage = await super.errorMessage$();
            return false;
        }

        const xmlText = await this.getValue$();
        const parsed = IsValidFeed.parseFeed(xmlText);
        if (!parsed.valid) {
            this.#errorMessage = parsed.error;
            return false;
        }

        if (this.#options.feedType !== 'any' && parsed.feedType !== this.#options.feedType) {
            this.#errorMessage = `Feed type mismatch: expected "${this.#options.feedType}", got "${parsed.feedType}".`;
            return false;
        }

        if (parsed.items.length < this.#options.minItems) {
            this.#errorMessage = `Feed has ${parsed.items.length} item(s), below minimum required ${this.#options.minItems}.`;
            return false;
        }

        if (this.#options.requireItemDates) {
            const missingDate = parsed.items.some((item) => item.dateMs === null);
            if (missingDate) {
                this.#errorMessage = 'One or more feed items are missing a valid publication/updated date.';
                return false;
            }
        }

        if (this.#options.maxAgeDays !== null) {
            if (parsed.latestDateMs === null) {
                this.#errorMessage = 'Cannot check feed freshness: no items contain a valid publication/updated date.';
                return false;
            }

            const nowMs = resolveNowMs(this.#options.now, 'IsValidFeed');
            const ageDays = (nowMs - parsed.latestDateMs) / MS_PER_DAY;
            if (ageDays > this.#options.maxAgeDays) {
                this.#errorMessage = `Feed is stale: latest item is ${ageDays.toFixed(1)} day(s) old (maximum allowed: ${this.#options.maxAgeDays}, latest: ${new Date(parsed.latestDateMs).toISOString()}).`;
                return false;
            }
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
