export const ACTIVE_LINK_RELS = new Set(['stylesheet', 'preload', 'modulepreload', 'manifest']);
export const PASSIVE_LINK_RELS = new Set(['icon', 'shortcut', 'apple-touch-icon']);

/**
 * Checks whether an HTML `rel` attribute contains a target token or intersects a Set of tokens.
 *
 * @param {string|undefined} rel
 * @param {string|Set<string>} target
 * @returns {boolean}
 */
export function hasRelToken(rel, target) {
    if (!rel) return false;
    const tokens = rel.toLowerCase().split(/\s+/);
    if (target instanceof Set) {
        return tokens.some((token) => target.has(token));
    }
    return tokens.includes(String(target).toLowerCase());
}

/**
 * Checks whether text appears to be an HTML document rather than plain text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeHtml(text) {
    if (typeof text !== 'string') return false;
    return /^\s*<(?:!DOCTYPE|html|head|body|div)/i.test(text) || /<\/(?:html|head|body)>/i.test(text);
}

/**
 * Decodes common named and numeric HTML entities in text or attribute values.
 *
 * @param {string} str
 * @returns {string}
 */
export function decodeHtmlEntities(str) {
    if (typeof str !== 'string') {
        return '';
    }
    return str
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&quot;/gi, '"')
        .replace(/&apos;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&');
}

/**
 * Removes HTML comments (`<!-- ... -->`) from markup.
 *
 * @param {string} html
 * @returns {string}
 */
export function stripHtmlComments(html) {
    if (typeof html !== 'string') {
        return '';
    }
    return html.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Parses an HTML attribute string into a lowercased key-value map and detects
 * whether the tag ended with a standalone self-closing `/` outside quotes/unquoted values.
 *
 * @param {string} attrStr
 * @returns {{ attrs: Record<string, string>, selfClosing: boolean }}
 */
function parseAttributesAndSelfClosing(attrStr) {
    const attrs = {};
    let selfClosing = false;
    let pos = 0;
    const len = attrStr.length;

    while (pos < len) {
        while (pos < len && /\s/.test(attrStr[pos])) pos++;
        if (pos >= len) break;

        if (attrStr[pos] === '/') {
            const rest = attrStr.slice(pos + 1).trim();
            if (rest.length === 0) {
                selfClosing = true;
                break;
            }
            pos++;
            continue;
        }

        let nameEnd = pos;
        while (nameEnd < len && !/[\s=/>]/.test(attrStr[nameEnd])) {
            nameEnd++;
        }
        if (nameEnd === pos) {
            pos++;
            continue;
        }

        const name = attrStr.slice(pos, nameEnd).toLowerCase();
        pos = nameEnd;

        while (pos < len && /\s/.test(attrStr[pos])) pos++;

        if (pos >= len || attrStr[pos] !== '=') {
            attrs[name] = '';
            continue;
        }

        pos++; // skip '='
        while (pos < len && /\s/.test(attrStr[pos])) pos++;

        if (pos >= len) {
            attrs[name] = '';
            break;
        }

        const ch = attrStr[pos];
        let value = '';
        if (ch === '"' || ch === "'") {
            const quote = ch;
            pos++;
            const closeIdx = attrStr.indexOf(quote, pos);
            if (closeIdx === -1) {
                value = attrStr.slice(pos);
                pos = len;
            } else {
                value = attrStr.slice(pos, closeIdx);
                pos = closeIdx + 1;
            }
        } else {
            let valEnd = pos;
            while (valEnd < len && !/[\s>]/.test(attrStr[valEnd])) {
                valEnd++;
            }
            value = attrStr.slice(pos, valEnd);
            pos = valEnd;
        }

        attrs[name] = decodeHtmlEntities(value);
    }

    return { attrs, selfClosing };
}

/**
 * Finds the end index (`>`) of an opening tag starting after `<`,
 * respecting quoted attribute values that may contain `>`.
 *
 * @param {string} html
 * @param {number} startPos
 * @returns {number}
 */
function findTagEnd(html, startPos) {
    let pos = startPos;
    const len = html.length;
    let inQuote = null;

    while (pos < len) {
        const ch = html[pos];
        if (inQuote) {
            if (ch === inQuote) {
                inQuote = null;
            }
        } else if (ch === '"' || ch === "'") {
            inQuote = ch;
        } else if (ch === '>') {
            return pos;
        }
        pos++;
    }

    return -1;
}

/**
 * Scans HTML markup inline (respecting comments, quotes, and raw `<script>`/`<style>` bodies)
 * and returns opening/self-closing tags with lowercased names and entity-decoded attributes.
 *
 * @param {string} html
 * @returns {Array<{ tagName: string, attrs: Record<string, string>, selfClosing: boolean }>}
 */
export function parseHtmlTags(html) {
    if (typeof html !== 'string' || html.length === 0) {
        return [];
    }

    const tags = [];
    let pos = 0;
    const len = html.length;

    while (pos < len) {
        const ltIdx = html.indexOf('<', pos);
        if (ltIdx === -1) break;

        if (html.startsWith('<!--', ltIdx)) {
            const endComment = html.indexOf('-->', ltIdx + 4);
            pos = endComment === -1 ? len : endComment + 3;
            continue;
        }

        if (html[ltIdx + 1] === '/' || html[ltIdx + 1] === '!' || html[ltIdx + 1] === '?') {
            const gtIdx = html.indexOf('>', ltIdx + 1);
            if (gtIdx === -1) break;
            pos = gtIdx + 1;
            continue;
        }

        const gtIdx = findTagEnd(html, ltIdx + 1);
        if (gtIdx === -1) break;

        const rawContent = html.slice(ltIdx + 1, gtIdx).trim();
        const nameMatch = rawContent.match(/^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/);
        if (!nameMatch) {
            pos = ltIdx + 1;
            continue;
        }

        const tagName = nameMatch[1].toLowerCase();
        const { attrs, selfClosing } = parseAttributesAndSelfClosing(nameMatch[2]);
        tags.push({ tagName, attrs, selfClosing });
        pos = gtIdx + 1;

        if (!selfClosing && (tagName === 'script' || tagName === 'style')) {
            const closeRe = new RegExp(`</${tagName}\\s*>`, 'ig');
            closeRe.lastIndex = pos;
            const closeMatch = closeRe.exec(html);
            pos = closeMatch ? closeMatch.index + closeMatch[0].length : len;
        }
    }

    return tags;
}

/**
 * Extracts inner text contents for all elements matching `tagName` (case-insensitive),
 * skipping HTML comments, `<script>`/`<style>` raw bodies (unless targeting those tags),
 * and any optional container tags (e.g. `['svg']`).
 *
 * @param {string} html
 * @param {string} tagName
 * @param {Object} [options={}]
 * @param {string[]} [options.skipContainers=[]]
 * @returns {string[]}
 */
export function extractTagContents(html, tagName, options = {}) {
    if (typeof html !== 'string' || html.length === 0) {
        return [];
    }

    const target = tagName.toLowerCase();
    const skipContainers = new Set((options.skipContainers || []).map((t) => t.toLowerCase()));
    const results = [];
    let pos = 0;
    const len = html.length;

    while (pos < len) {
        const ltIdx = html.indexOf('<', pos);
        if (ltIdx === -1) break;

        if (html.startsWith('<!--', ltIdx)) {
            const endComment = html.indexOf('-->', ltIdx + 4);
            pos = endComment === -1 ? len : endComment + 3;
            continue;
        }

        if (html[ltIdx + 1] === '/' || html[ltIdx + 1] === '!' || html[ltIdx + 1] === '?') {
            const gtIdx = html.indexOf('>', ltIdx + 1);
            if (gtIdx === -1) break;
            pos = gtIdx + 1;
            continue;
        }

        const gtIdx = findTagEnd(html, ltIdx + 1);
        if (gtIdx === -1) break;

        const rawContent = html.slice(ltIdx + 1, gtIdx).trim();
        const nameMatch = rawContent.match(/^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/);
        if (!nameMatch) {
            pos = ltIdx + 1;
            continue;
        }

        const currentTag = nameMatch[1].toLowerCase();
        const { selfClosing } = parseAttributesAndSelfClosing(nameMatch[2]);
        pos = gtIdx + 1;

        if (selfClosing) {
            continue;
        }

        if (currentTag === target) {
            const closeRe = new RegExp(`</${currentTag}\\s*>`, 'ig');
            closeRe.lastIndex = pos;
            const closeMatch = closeRe.exec(html);
            if (closeMatch) {
                results.push(html.slice(pos, closeMatch.index));
                pos = closeMatch.index + closeMatch[0].length;
            } else {
                break;
            }
            continue;
        }

        if (currentTag === 'script' || currentTag === 'style' || skipContainers.has(currentTag)) {
            const closeRe = new RegExp(`</${currentTag}\\s*>`, 'ig');
            closeRe.lastIndex = pos;
            const closeMatch = closeRe.exec(html);
            pos = closeMatch ? closeMatch.index + closeMatch[0].length : len;
        }
    }

    return results;
}

/**
 * Extracts URL strings from CSS `url(...)` functions.
 *
 * @param {string} cssText
 * @returns {string[]}
 */
export function extractCssUrls(cssText) {
    if (typeof cssText !== 'string' || cssText.length === 0) {
        return [];
    }

    const urls = [];
    const regex = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'"\s)]+))\s*\)/gi;
    let match;

    while ((match = regex.exec(cssText)) !== null) {
        const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
        if (raw) {
            urls.push(decodeHtmlEntities(raw));
        }
    }

    return urls;
}

/**
 * Parses candidate URLs from an HTML `srcset` attribute, stripping width/density descriptors.
 * Handles comma-separated candidates with or without surrounding whitespace.
 *
 * @param {string} srcset
 * @returns {string[]}
 */
export function parseSrcsetUrls(srcset) {
    if (typeof srcset !== 'string' || srcset.trim().length === 0) {
        return [];
    }

    const urls = [];
    const regex = /\s*([^,\s]+)(?:\s+\d+(?:\.\d+)?[wx])?\s*(?:,|$)/gi;
    let match;

    while ((match = regex.exec(srcset)) !== null) {
        const url = match[1].trim();
        if (url) {
            urls.push(url);
        }
    }

    return urls;
}
