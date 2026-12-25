# ServerMonitor

[![Deploy](https://github.com/AlexeyPlodenko/server-monitor/actions/workflows/deploy.yml/badge.svg)](https://github.com/AlexeyPlodenko/server-monitor/actions/workflows/deploy.yml)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-359%20passing-brightgreen.svg)](https://github.com/AlexeyPlodenko/server-monitor)
[![License](https://img.shields.io/badge/license-Polyform-blue.svg)](package.json)

A standalone Node.js script that monitors web services availability and sends notifications to Slack, Discord and/or Telegram.

The following tests for an HTTP endpoint can be performed:

* HTTP status code verification with wildcard support (`IsStatusCode`)
* Response time threshold & network stage timing (`HasLoadedWithinMs`)
* Response MIME type validation (`HasMimeType`, `IsMimeType`)
* Text content presence, forbidden text & regex matching (`HasText`, `DoesNotHaveText`, `MatchesRegex`)
* HTTP header & security header validation (`HasHeader`, `HasSecurityHeaders`)
* JSON syntax & JSON path assertions (`IsValidJson`, `HasJsonPath`)
* Response size bounds (`HasContentLength`) & multi-hop redirect chain validation (`HasRedirectChain`)
* Non-empty body check (`NotEmpty`)
* Base URL and HTTPS redirect validation (`HasBaseUrl`)
* XML document structure validation (`IsValidXml`)
* `robots.txt` format and directive validation (`IsValidRobotsTxt`)
* `sitemap.xml` structure and URL validation (`IsValidSitemapXml`)
* Web App Manifest (`site.webmanifest`) structure validation (`IsValidWebmanifest`)
* SEO meta tag & `noindex` checks (`HasSeoMeta`), mixed content detection (`HasNoMixedContent`), and HTML page link/asset crawling (`QueuePageLinks`)
* Nested `<sitemapindex>` crawling (`QueueSitemapLinks` with `followSitemapIndex: true`)
* RSS 2.0 / Atom 1.0 feed validation & freshness (`IsValidFeed`), `security.txt` (`IsValidSecurityTxt`), and `ads.txt` (`IsValidAdsTxt`) validation
* Content-change / defacement detection via SHA-256 baseline (`HasUnchangedContent`)
* SSL/TLS certificate expiration, trust, hostname, issuer, TLS version & chain validation (`HasValidSslCertificate` with `JsFetch`, `JsConnect`, or `JsTls`)
* DNS record monitoring for `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS`, `CAA`, `SOA`, `SRV`, `PTR` (`HasDnsRecord` with `JsDns`)
* Domain expiration, status & nameserver monitoring via IANA RDAP with WHOIS fallback (`HasValidDomain` with `JsRdap`)
* DNSBL IP & domain blacklist checks (`NotOnDnsbl` with `JsDns`)

You can monitor as many hosts (domains) at the same time as you want.

## Messages

<a href="https://plodenko.com/server-monitor/cli-log-output-example.png"><img src="https://plodenko.com/server-monitor/cli-log-output-example.png" height="200" style="margin: 0 5px 5px 0;" alt="CLI log output example" /></a>
<a href="https://plodenko.com/server-monitor/discord-log-example.png"><img src="https://plodenko.com/server-monitor/discord-log-example.png" height="200" style="margin: 0 5px 5px 0;" alt="Discord output example" /></a>
<a href="https://plodenko.com/server-monitor/slack-log-example.png"><img src="https://plodenko.com/server-monitor/slack-log-example.png" height="200" style="margin: 0 5px 5px 0;" alt="Slack output example" /></a>
<a href="https://plodenko.com/server-monitor/telegram-log-example.png"><img src="https://plodenko.com/server-monitor/telegram-log-example.png" height="200" style="margin: 0 5px 5px 0;" alt="Telegram output example" /></a>

<div style="clear: both;"></div>

## First run

1. Create `/config.js` file (check the Configuration section for details):
    ```javascript
    export const config = {
        sendSlackMessages: true,
        sendDiscordMessages: true,
        sendTelegramMessages: true,
        logDateTime: true,
        cooldownMs: 1000,
        sameDomainDelayMs: 1000,
        stateSaveIntervalSeconds: 600,
        deduplicationTimeoutMs: 3600000
    };
    ```
2. Create the tests in the `/tests/` directory
3. Execute `npm install` to install NPM packages
4. Add your first tests file. See the Tests section for examples

## Configuration

The `config.js` file contains global settings for the application:

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `sendSlackMessages` | Boolean | - | Enable or disable Slack notifications globally. |
| `sendDiscordMessages` | Boolean | - | Enable or disable Discord notifications globally. |
| `sendTelegramMessages` | Boolean | - | Enable or disable Telegram notifications globally. |
| `logDateTime` | Boolean | `false` | Enable or disable date and time in console output. |
| `cooldownMs` | Number | `1000` | Delay in milliseconds before starting tests after application launch. |
| `sameDomainDelayMs` | Number | `1000` | Minimum delay between consecutive tests targeting the same domain. |
| `stateSaveIntervalSeconds` | Number | `60` | Frequency in seconds at which the application state is saved to storage. |
| `deduplicationTimeoutMs` | Number | `3600000` | De-duplication Duration: Sets how long a message remains in memory; during this time, no duplicate alerts will be sent. |

## Tests

Create a `.js` file in the `/tests/` directory with the following structure:

```javascript
import JsFetch from "../src/lib/requests/JsFetch.js";
import IsStatusCode from "../src/lib/validators/IsStatusCode.js";
import HasMimeType from "../src/lib/validators/HasMimeType.js";
import HasText from "../src/lib/validators/HasText.js";
import HasLoadedWithinMs from "../src/lib/validators/HasLoadedWithinMs.js";
import NotEmpty from "../src/lib/validators/NotEmpty.js";
import HasBaseUrl from "../src/lib/validators/HasBaseUrl.js";
import IsValidXml from "../src/lib/validators/IsValidXml.js";
import IsValidRobotsTxt from "../src/lib/validators/IsValidRobotsTxt.js";
import IsValidSitemapXml from "../src/lib/validators/IsValidSitemapXml.js";
import IsValidWebmanifest from "../src/lib/validators/IsValidWebmanifest.js";

/**
 * @type {Test[]}
 */
export const tests = [
    {
        name: 'example.com loads',
        url: 'https://example.com',
        runEveryMs: 60000, // 1 minute
        request: JsFetch,
        validators: [
            new IsStatusCode(200),
            new HasText('Example Domain'),
            new HasLoadedWithinMs(1000),
            new HasBaseUrl('https://example.com')
        ],
        slackWebhookUrl: 'https://hooks.slack.com/services/XXX',
        discordWebhookUrl: 'https://discordapp.com/api/webhooks/XXX',
        telegram: {
            botToken: 'XXX',
            chatId: 'XXX'
        }
    }
];
```

### Available Validators

All validator classes are located in `src/lib/validators/` and extend `AbstractValidator`.

| Validator | Description | Usage Example |
|-----------|-------------|---------------|
| `IsStatusCode` | Verifies response HTTP status code. Accepts a single code, numeric string, wildcard (`'2xx'`, `'20x'`), or array of allowed patterns. | `new IsStatusCode(200)` or `new IsStatusCode(['2xx', 301])` |
| `HasText` | Checks if the response body contains the specified string. | `new HasText('Example Domain')` |
| `DoesNotHaveText` | Fails if the response body contains any forbidden string (e.g., `'Fatal error'`, `'Maintenance'`). Options: `caseSensitive` (default `true`). | `new DoesNotHaveText(['Fatal error', 'Exception'], { caseSensitive: false })` |
| `MatchesRegex` | Asserts the response body matches (or does not match with `negate: true`) one or more `RegExp` patterns. | `new MatchesRegex(/status:\s*ok/i)` or `new MatchesRegex(/traceback/i, { negate: true })` |
| `HasHeader` | Checks HTTP response header presence or value (`equals`, `includes`, `excludes`, `matches`, `absent`, `caseSensitive`, `requirePresent`). Case-insensitive header lookup. | `new HasHeader('X-Robots-Tag', { excludes: 'noindex' })` |
| `HasSecurityHeaders` | Checks common security headers (`strict-transport-security`, `x-content-type-options`, `x-frame-options` or CSP `frame-ancestors`, `referrer-policy`) plus opt-in `contentSecurityPolicy`, `permissionsPolicy`, and `forbidPoweredBy`. | `new HasSecurityHeaders({ minHstsMaxAge: 86400, forbidPoweredBy: true })` |
| `IsValidJson` | Validates JSON syntax and optional `rootType` (`'any'`, `'object'`, `'array'`) / `allowEmpty`. | `new IsValidJson({ rootType: 'object' })` |
| `HasJsonPath` | Extracts a JSON value by dot/bracket path (e.g., `$.data.items[0]["api-version"]`, `.length`) and asserts `equals`, `notEquals`, `type`, `includes`, `matches`, `min`, `max`, `minLength`, `maxLength`, or `predicate`. | `new HasJsonPath('status', { equals: 'ok' })` |
| `HasContentLength` | Validates response byte length bounds (`minBytes`, `maxBytes`). Uses actual UTF-8 bytes by default, or the `Content-Length` header with `useHeaderOnly: true`. | `new HasContentLength({ minBytes: 512, maxBytes: 1048576 })` |
| `HasRedirectChain` | Validates multi-hop redirect chains when `JsFetch` is configured with `followRedirects: true`. Options: `minHops`, `maxHops`, `expectedFinalUrl`, `expectedFinalOrigin`, `expectedStatuses`, `forbidHttpDowngrade`. | `new HasRedirectChain({ maxHops: 3, forbidHttpDowngrade: true, expectedFinalOrigin: 'https://example.com' })` |
| `NotEmpty` | Verifies that the response body is not empty. | `new NotEmpty()` |
| `HasMimeType` / `IsMimeType` | Validates `Content-Type` response header (supports wildcards like `text/*`). | `new HasMimeType('text/html')` or `new HasMimeType(['text/xml', 'application/xml'])` |
| `HasLoadedWithinMs` | Checks if total response time is within threshold. Optionally checks individual network stage latencies (dns, connect, tls). | `new HasLoadedWithinMs(1000)` |
| `HasBaseUrl` | Verifies final response/redirect origin matches expected base URL or list of allowed base URLs. | `new HasBaseUrl('https://example.com')` |
| `IsValidXml` | Validates XML syntax, root element, and proper tag nesting. | `new IsValidXml()` |
| `IsValidRobotsTxt` | Validates `robots.txt` format, record blocks, and directive rules. Options: `allowEmpty`, `requireUserAgent`, `requireSitemap`. | `new IsValidRobotsTxt({ requireUserAgent: true, requireSitemap: true })` |
| `IsValidSitemapXml` | Validates `sitemap.xml` structure (`<urlset>` or `<sitemapindex>`), `<loc>` URLs, `<lastmod>`, `<changefreq>`, and `<priority>`. | `new IsValidSitemapXml()` |
| `QueueSitemapLinks` | Validates `<urlset>` (or nested `<sitemapindex>` with `followSitemapIndex: true`) and enqueues unique page `<url><loc>` URLs into the persistent SQLite background queue for rate-limited HTTP status verification (ignores `<image:loc>`; place last in `validators`). Options: `validStatusCodes` (default `[200]`, supports wildcards like `'2xx'`/`'20x'`), `delayBetweenRequestsMs` (default `3000`), `maxAttempts` (default `2`), `maxFailures` (default `5`; `0`/`null` disables early stop), `maxFailureStatusCodes` (default `null` = all failures; supports codes/wildcards like `'5xx'`/`'50x'`), `method` (default `'GET'`), `followSitemapIndex` (default `false`), `maxDepth` (default `2`), `maxSubSitemaps` (default `25`), `maxUrls` (default `50000`). | `new QueueSitemapLinks({ validStatusCodes: [200], followSitemapIndex: true, maxDepth: 2 })` |
| `QueuePageLinks` | Extracts links (`<a>`, `<area>`) and assets (`<img>`, `<script>`, `<link>`, `<iframe>`, `<source>`, `<video>`, `<audio>`, `<embed>`, `<object>`) from HTML (respecting `<base href>`) and enqueues unique HTTP/HTTPS URLs into the SQLite background queue. Options: queue options above plus `includeLinks` (default `true`), `includeAssets` (default `true`), `includeExternal` (default `false`), `ignorePatterns`, `maxUrls` (default `500`), `allowEmpty` (default `false`). | `new QueuePageLinks({ includeExternal: false, maxUrls: 200 })` |
| `IsValidWebmanifest` | Validates Web App Manifest (`site.webmanifest`) JSON format and properties. Options: `allowEmpty`, `requireName`, `requireShortName`, `requireStartUrl`, `requireIcons`. | `new IsValidWebmanifest({ requireName: true, requireIcons: true })` |
| `HasSeoMeta` | Checks HTML SEO health: forbids `noindex` (`<meta name="robots\|googlebot">` and `X-Robots-Tag`), validates `<title>`, `<meta name="description">`, `<link rel="canonical">`, and optional Open Graph tags. Options: `forbidNoIndex` (default `true`), `checkRobotsHeader` (default `true`), `requireTitle` (default `true`), `minTitleLength`, `maxTitleLength`, `requireDescription` (default `true`), `minDescriptionLength`, `maxDescriptionLength`, `requireCanonical` (default `false`), `expectedCanonical`, `requireOpenGraph` (`boolean \| string[]`). | `new HasSeoMeta({ requireCanonical: true, requireOpenGraph: true })` |
| `HasNoMixedContent` | Flags insecure `http://` active (`script`, `iframe`, `object`, `embed`, `stylesheet`/`preload`/`modulepreload`/`manifest` `link`) and passive (`img`, `srcset`, `source`, `audio`, `video`, `poster`, `icon`/`shortcut`/`apple-touch-icon` `link`, inline/`<style>` `url(...)`) resources on `https://` pages. Options: `onlyOnHttps` (default `true`), `checkActiveOnly` (default `false`), `ignorePatterns`, `maxReported` (default `10`). | `new HasNoMixedContent({ checkActiveOnly: false })` |
| `IsValidFeed` | Validates RSS 2.0 (`<rss>`) and Atom 1.0 (`<feed>`) XML structure, item count, and freshness. Options: `feedType` (`'any' \| 'rss' \| 'atom'`), `minItems` (default `1`), `maxAgeDays`, `requireItemDates` (default `false`). | `new IsValidFeed({ feedType: 'rss', maxAgeDays: 14 })` |
| `IsValidSecurityTxt` | Validates RFC 9116 `/.well-known/security.txt` (plain or OpenPGP clearsigned): `Contact`, single RFC 3339 `Expires` with expiry threshold, and HTTPS/encryption URI rules. Options: `minDaysRemaining` (default `14`), `requireCanonical` (default `false`), `requireEncryption` (default `false`). | `new IsValidSecurityTxt({ minDaysRemaining: 14, requireCanonical: true })` |
| `IsValidAdsTxt` | Validates IAB `ads.txt` / `app-ads.txt` seller records (`DIRECT`/`RESELLER`), variables, and comments. Options: `allowEmpty` (default `false`), `requireRecord`, `expectedEntries`. | `new IsValidAdsTxt({ expectedEntries: ['google.com, pub-123, DIRECT'] })` |
| `HasUnchangedContent` | Detects unexpected page changes/defacement by comparing normalized SHA-256 content hashes against SQLite `Storage` baseline (auto-injected by `Pinger`) or explicit `expectedHash`. Options: `expectedHash`, `stateKey`, `updateBaselineOnChange` (default `false`), `stripComments`, `stripScripts`, `collapseWhitespace`, `ignorePatterns`, `extractPattern`, `store`. | `new HasUnchangedContent({ stripComments: true, stripScripts: true, collapseWhitespace: true })` |
| `HasValidSslCertificate` | Validates SSL/TLS certificate expiry, trust, hostname/SAN, minimum TLS version, issuer, and optional intermediate chain expiry (works with `JsFetch`, `JsConnect`, and `JsTls`). Options: `minDaysRemaining` (default `14`), `requireAuthorized` (default `true`), `checkHostname` (default `true`), `expectedHostname`, `minTlsVersion`, `expectedIssuer`, `checkChainExpiry` (default `false`), `minChainDaysRemaining`. | `new HasValidSslCertificate({ minDaysRemaining: 14, minTlsVersion: 'TLSv1.2' })` |
| `HasDnsRecord` | Validates DNS records via `JsDns` (`A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS`, `CAA`, `SOA`, `SRV`, `PTR`). Options: `hostname`, `includes`, `excludes`, `exact`, `matches`, `minCount`, `maxCount`, `allowEmpty`. | `new HasDnsRecord('TXT', { hostname: '_dmarc.example.com', includes: 'v=DMARC1' })` |
| `HasValidDomain` | Validates domain expiration, status (normalizing camelCase/hyphenated/spaced forms), and nameservers via `JsRdap`. Options: `minDaysRemaining` (default `30`), `requireExpirationDate` (default `true`; set `false` for registries like `.lv` that omit expiry dates), `allowedStatuses`, `forbiddenStatuses`, `expectedNameservers`. | `new HasValidDomain({ minDaysRemaining: 30, expectedNameservers: ['ns1.example.com'] })` |
| `NotOnDnsbl` | Checks server IP(s) or domain against DNSBL zones via `JsDns` and distinguishes query errors (e.g., Spamhaus open-resolver code `127.255.255.254`) from actual listings. Options: `mode` (`'ip'` \| `'domain'`), `zones`, `ip`, `hostname`, `includeTxtReason`, `failOnZoneError`, `ignoreReturnCodes`. | `new NotOnDnsbl({ mode: 'ip', zones: ['zen.spamhaus.org', 'bl.spamcop.net'] })` |

### API, JSON, Headers & Redirect Chain Examples

`JsFetch` supports request payloads (`body` / `json`), custom HTTP methods, buffered response caps (`maxResponseBytes`, default 10 MiB; `null` to disable), hard total request deadlines (`totalTimeout`, defaulting to `timeout`; `null` to disable), unread stream cleanup via `close()`, and opt-in redirect tracking (`followRedirects: true`, `maxRedirects: 10`, stripping `Authorization`/`Proxy-Authorization`/`Cookie`/`Host` on cross-origin redirects):

```javascript
import JsFetch from "../src/lib/requests/JsFetch.js";
import IsStatusCode from "../src/lib/validators/IsStatusCode.js";
import DoesNotHaveText from "../src/lib/validators/DoesNotHaveText.js";
import HasHeader from "../src/lib/validators/HasHeader.js";
import HasSecurityHeaders from "../src/lib/validators/HasSecurityHeaders.js";
import HasJsonPath from "../src/lib/validators/HasJsonPath.js";
import HasRedirectChain from "../src/lib/validators/HasRedirectChain.js";

export const tests = [
    {
        name: 'API health check (POST JSON)',
        url: 'https://api.example.com/health',
        requestOptions: {
            method: 'POST',
            json: { query: '{ health { status } }' }
        },
        runEveryMs: 60000,
        request: JsFetch,
        validators: [
            new IsStatusCode('2xx'),
            new HasJsonPath('$.data.health.status', { equals: 'ok' })
        ]
    },
    {
        name: 'Canonical HTTPS redirect & security headers',
        url: 'http://example.com',
        requestOptions: { followRedirects: true, maxRedirects: 5 },
        runEveryMs: 300000,
        request: JsFetch,
        validators: [
            new IsStatusCode(200),
            new HasRedirectChain({
                minHops: 1,
                maxHops: 3,
                expectedStatuses: [301],
                expectedFinalOrigin: 'https://example.com',
                forbidHttpDowngrade: true
            }),
            new HasHeader('X-Robots-Tag', { excludes: 'noindex' }),
            new HasSecurityHeaders({ minHstsMaxAge: 86400 }),
            new DoesNotHaveText(['Fatal error', 'Database connection'], { caseSensitive: false })
        ]
    }
];
```

### Website Quality, SEO, Feeds & Crawl Examples

```javascript
import JsFetch from "../src/lib/requests/JsFetch.js";
import IsStatusCode from "../src/lib/validators/IsStatusCode.js";
import HasSeoMeta from "../src/lib/validators/HasSeoMeta.js";
import HasNoMixedContent from "../src/lib/validators/HasNoMixedContent.js";
import QueuePageLinks from "../src/lib/validators/QueuePageLinks.js";
import IsValidFeed from "../src/lib/validators/IsValidFeed.js";
import IsValidSecurityTxt from "../src/lib/validators/IsValidSecurityTxt.js";
import HasUnchangedContent from "../src/lib/validators/HasUnchangedContent.js";

export const tests = [
    {
        name: 'example.com SEO, mixed content & defacement check',
        url: 'https://example.com/',
        runEveryMs: 3600000,
        request: JsFetch,
        validators: [
            new IsStatusCode(200),
            new HasSeoMeta({ requireCanonical: true, requireOpenGraph: true }),
            new HasNoMixedContent(),
            new HasUnchangedContent({ stripComments: true, stripScripts: true, collapseWhitespace: true })
        ]
    },
    {
        name: 'example.com homepage links & assets crawl',
        url: 'https://example.com/',
        runEveryMs: 86400000,
        request: JsFetch,
        validators: [
            new IsStatusCode(200),
            new QueuePageLinks({ includeExternal: false, maxUrls: 200 })
        ]
    },
    {
        name: 'example.com RSS feed freshness',
        url: 'https://example.com/feed.xml',
        runEveryMs: 3600000,
        request: JsFetch,
        validators: [
            new IsStatusCode(200),
            new IsValidFeed({ feedType: 'rss', maxAgeDays: 14 })
        ]
    },
    {
        name: 'example.com security.txt',
        url: 'https://example.com/.well-known/security.txt',
        runEveryMs: 86400000,
        request: JsFetch,
        validators: [
            new IsStatusCode(200),
            new IsValidSecurityTxt({ minDaysRemaining: 14, requireCanonical: true })
        ]
    }
];
```

### SSL/TLS, DNS, Domain & DNSBL Request Drivers

In addition to `JsFetch` and `JsConnect` (both of which also expose TLS metadata for `HasValidSslCertificate` on HTTPS URLs), ServerMonitor includes three dedicated drivers:

```javascript
import JsTls from "../src/lib/requests/JsTls.js";
import JsDns from "../src/lib/requests/JsDns.js";
import JsRdap from "../src/lib/requests/JsRdap.js";
import HasValidSslCertificate from "../src/lib/validators/HasValidSslCertificate.js";
import HasDnsRecord from "../src/lib/validators/HasDnsRecord.js";
import HasValidDomain from "../src/lib/validators/HasValidDomain.js";
import NotOnDnsbl from "../src/lib/validators/NotOnDnsbl.js";

export const tests = [
    {
        name: 'example.com mail TLS certificate',
        url: 'smtps://mail.example.com:465',
        runEveryMs: 3600000,
        request: JsTls,
        validators: [
            new HasValidSslCertificate({ minDaysRemaining: 14, minTlsVersion: 'TLSv1.2', checkChainExpiry: true })
        ]
    },
    {
        name: 'example.com DNS records',
        url: 'dns://example.com',
        requestOptions: { nameservers: ['1.1.1.1', '8.8.8.8'] },
        runEveryMs: 3600000,
        request: JsDns,
        validators: [
            new HasDnsRecord('A', { includes: '203.0.113.10' }),
            new HasDnsRecord('TXT', { hostname: '_dmarc.example.com', includes: 'v=DMARC1' })
        ]
    },
    {
        name: 'example.com DNSBL check',
        url: 'dns://example.com',
        // Note: Spamhaus rejects public/open resolvers (1.1.1.1, 8.8.8.8) with 127.255.255.254.
        // Use your host's recursive resolver or a non-Spamhaus zone list.
        runEveryMs: 3600000,
        request: JsDns,
        validators: [
            new NotOnDnsbl({ mode: 'ip' })
        ]
    },
    {
        name: 'example.com domain registration',
        url: 'https://example.com',
        runEveryMs: 86400000,
        request: JsRdap,
        validators: [
            new HasValidDomain({ minDaysRemaining: 30, expectedNameservers: ['ns1.example.com', 'ns2.example.com'] })
        ]
    },
    {
        name: 'example.lv domain status (WHOIS fallback)',
        url: 'https://example.lv',
        runEveryMs: 86400000,
        request: JsRdap,
        validators: [
            // .lv registry WHOIS does not publish expiration dates
            new HasValidDomain({ requireExpirationDate: false, expectedNameservers: ['ns1.example.lv'] })
        ]
    }
];
```

### Advanced Options

**Bypassing SSL Certificate Validation (e.g., Cloudflare Proxies)**

When you put your website behind a proxy like Cloudflare and you want to test the origin server directly by its IP address using HTTPS, Node.js will fail with an error like this:

`unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca`

This happens because the origin certificate (e.g., a Cloudflare Origin CA or a self-signed certificate) is not in the trusted root store, or the IP does not match the certificate's hostname.

To handle this, you can pass `requestOptions: { rejectUnauthorized: false }` to the specific test. This instructs the underlying Node.js HTTP request to skip SSL validation for that test block only.

```javascript
    {
        name: 'example.com origin connects',
        url: 'https://example.com',
        ip: '203.0.113.1', // The direct origin IP
        requestOptions: { rejectUnauthorized: false }, // Skips SSL verification
        runEveryMs: 60000,
        request: JsConnect,
        validators: [
            new HasLoadedWithinMs(1000)
        ]
    }
```

## Code Stability & Testing

ServerMonitor maintains high code stability and reliability standards:

* **Automated Unit Testing Suite**: 359 tests covering all HTTP/TLS/DNS/RDAP request drivers, timing instrumentation, HTML parser, SQLite state storage, background queue, and validators using Node.js's native test runner (`node --test`).
* **Pre-push Gate (`.githooks/pre-push`)**: Runs `npm test` locally before every `git push` (saving GitHub Actions CI minutes). Enable once per clone with `npm run hooks:install`.
* **Strict Validation Isolation**: Custom validators extend `AbstractValidator` and throw isolated `ValidationFailed` exceptions on check failure without crashing the monitoring process.
* **State & Notification Reliability**: Persistent SQLite state (`better-sqlite3`) prevents redundant duplicate alerts across restarts via configurable de-duplication timeout.

To enable the local pre-push test hook once per clone:

```bash
npm run hooks:install
```

To run the unit test suite locally:

```bash
npm test
```

To inspect queued sitemap link-check progress and recent jobs (read-only against `state/state.db`):

```bash
npm run queue:status
```

To continuously monitor queue progress (refreshes every 3s; override with `-- --interval=5000`):

```bash
npm run queue:watch
```

## Running with Docker

1. Ensure you have `Docker` and `Docker Compose` installed.
2. Create your `config.js` and add tests to the `/tests/` directory as described above.
3. Build and start the container:
   ```bash
   docker-compose up -d --build
   ```
4. View logs:
   ```bash
   docker logs -f server-monitor
   ```

## Production run (Alternative)

Use `pm2` NPM package to manage your application in the production environment.

1. Install `Node.js` and `NPM` on your server
2. Install `pm2` on the server - `npm install pm2@latest -g`
3. Execute `npm i` to install NPM packages
4. Navigate to the project root and execute `pm2 start ecosystem.config.cjs --env production` to start the app
5. _Execute `pm2 install pm2-logrotate` to install logrotate module, to prevent excessive log file growth_

### PM2 Configuration Details

The application is configured with the following parameters in `ecosystem.config.cjs`:

* **Name:** `server-monitor-pinger`
* **Script:** `./src/pinger.js`
* **Restart Policy:**
    * **Auto Restart:** `true` (`min_uptime: 10s`, `max_restarts: 10`, `exp_backoff_restart_delay: 1000`)
    * **Kill Timeout:** `20000` ms (waits for in-flight queue request, alert flush, and SQLite save)
    * **Cron Restart:** `0 3 * * *` (restarts every day at 3 AM)
    * **Max Memory Restart:** `400M`
* **Logging:**
    * **Log Date Format:** `YYYY-MM-DD HH:mm:ss`
    * **Output Log:** `./logs/out.log`
    * **Error Log:** `./logs/errors.log`
    * **Combined Logs:** Enabled
* **Environments:**
    * `development`: Default environment
    * `production`: Production environment (set with `--env production`)

### Automated Deployment (GitHub Actions -> GCP IAP Tunnel)

Pushes to `main` (and manual runs via `workflow_dispatch`) run [.github/workflows/deploy.yml](.github/workflows/deploy.yml) directly without re-running tests on GitHub (tests run locally in `.githooks/pre-push`). It authenticates to Google Cloud via **Workload Identity Federation** (OIDC), opens a **GCP IAP TCP tunnel** (keeping public port `22` closed), and deploys over native OpenSSH. Gitignored server files (`/config.js`, `/tests/*`, `/state/*`, `/logs/*`) remain untouched on the VM.

Configure these **GitHub `production` environment secrets** (`Settings -> Environments -> production -> Environment secrets`):

| Secret | Required | Default | Description |
|--------|----------|---------|-------------|
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Yes | - | Full resource name (`projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/<POOL>/providers/<PROVIDER>`). |
| `GCP_SERVICE_ACCOUNT` | Yes | - | Email of the GCP deploy service account (needs `roles/iap.tunnelResourceAccessor` and `roles/compute.viewer`). |
| `DEPLOY_SSH_KEY` | Yes | - | Private OpenSSH key authorized in the VM user's `~/.ssh/authorized_keys`. |
| `DEPLOY_SSH_KNOWN_HOSTS` | Yes | - | Host key entry using the instance name as alias: `<GCP_INSTANCE> ssh-ed25519 <PUBKEY>` (verified on the VM). |
| `GCP_PROJECT_ID` | Yes | - | GCP project ID hosting the VM. |
| `GCP_ZONE` | Yes | - | Compute Engine zone of the VM (e.g. `us-central1-a`). |
| `GCP_INSTANCE` | Yes | - | Compute Engine instance name (e.g. `<YOUR_INSTANCE>`). |
| `DEPLOY_USER` | Yes | - | Linux SSH username on the VM (e.g. `<YOUR_SSH_USER>`). |
| `DEPLOY_PORT` | No | `22` | SSH port on the VM. |
| `DEPLOY_PATH` | No | `/server-monitor` | Absolute path to the cloned repository on the VM. |

> **Public repository notes:**
> * All deployment parameters are stored as **secrets** (not `vars`) because GitHub Actions prints `vars.*` in plaintext in public workflow logs.
> * If using the default SSH port `22`, leaving `DEPLOY_PORT` unset avoids GitHub redacting `22` across timestamps and log lines.
> * Restrict the `production` environment's **Deployment branches and tags** setting to **Selected branches: `main`**.

One-time GCP setup (run in Cloud Shell or local `gcloud`):

```bash
export PROJECT_ID="<YOUR_PROJECT_ID>"
export PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
export ZONE="<YOUR_ZONE>"
export INSTANCE="<YOUR_INSTANCE>"
export SSH_PORT="22"
export REPO="AlexeyPlodenko/server-monitor"

# 1. Enable required GCP APIs
gcloud services enable \
  iap.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  compute.googleapis.com \
  --project="$PROJECT_ID"

# 2. Allow SSH only from Google's IAP range (35.235.240.0/20) to tagged VM(s)
gcloud compute firewall-rules create allow-ssh-from-iap \
  --project="$PROJECT_ID" \
  --direction=INGRESS \
  --action=ALLOW \
  --rules="tcp:${SSH_PORT}" \
  --source-ranges=35.235.240.0/20 \
  --target-tags=iap-ssh

gcloud compute instances add-tags "$INSTANCE" \
  --project="$PROJECT_ID" \
  --zone="$ZONE" \
  --tags=iap-ssh

# 3. Create a minimal deploy service account
gcloud iam service-accounts create github-deploy \
  --project="$PROJECT_ID" \
  --display-name="GitHub Actions IAP Deploy"

SA_EMAIL="github-deploy@${PROJECT_ID}.iam.gserviceaccount.com"

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/iap.tunnelResourceAccessor" \
  --condition="expression=destination.port == ${SSH_PORT},title=iap-ssh-only"

# (Optional tighter scope: bind roles/iap.tunnelResourceAccessor at the instance
# level via the IAP tunnel IAM API instead of the project level.)

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/compute.viewer"

# 4. Configure Workload Identity Federation restricted to main branch and production environment
# (Optionally also require assertion.repository_owner_id == '<NUMERIC_OWNER_ID>' to protect against repo rename/transfer.)
gcloud iam workload-identity-pools create github-pool \
  --project="$PROJECT_ID" \
  --location="global" \
  --display-name="GitHub Actions Pool"

gcloud iam workload-identity-pools providers create-oidc github-provider \
  --project="$PROJECT_ID" \
  --location="global" \
  --workload-identity-pool="github-pool" \
  --display-name="GitHub Actions Provider" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref,attribute.environment=assertion.environment" \
  --attribute-condition="assertion.repository == '${REPO}' && assertion.ref == 'refs/heads/main' && assertion.environment == 'production'"

gcloud iam service-accounts add-iam-policy-binding "$SA_EMAIL" \
  --project="$PROJECT_ID" \
  --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github-pool/attribute.repository/${REPO}"

# Print values for GitHub secrets
echo "GCP_WORKLOAD_IDENTITY_PROVIDER=projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github-pool/providers/github-provider"
echo "GCP_SERVICE_ACCOUNT=${SA_EMAIL}"
```

Then create a dedicated SSH deploy key and capture the VM's verified host key:

```bash
# On your workstation (do NOT commit these files)
ssh-keygen -t ed25519 -C "github-actions-server-monitor" -f ~/.ssh/server_monitor_deploy -N ""

# On the GCP VM: append server_monitor_deploy.pub to ~/.ssh/authorized_keys, then print the host key entry
echo "$(hostname) $(cat /etc/ssh/ssh_host_ed25519_key.pub)"
```

Store the private key in `DEPLOY_SSH_KEY` and the host key line (replacing `$(hostname)` with `<GCP_INSTANCE>` if they differ) in `DEPLOY_SSH_KNOWN_HOSTS`.

## Roadmap

See [docs/service-roadmap.md](docs/service-roadmap.md) for the phased plan to evolve `server-monitor` into a multi-tenant monitoring service.
