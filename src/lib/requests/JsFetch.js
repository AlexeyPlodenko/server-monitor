import {d, extractTlsInfo} from "../helpers.js";
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

/**
 * Safely destroys an active response stream and/or client request without
 * emitting unhandled EventEmitter 'error' events.
 *
 * @param {http.IncomingMessage|null} res
 * @param {http.ClientRequest|null} req
 * @param {Error} [err]
 */
function destroyResources(res, req, err) {
    if (res) {
        res.on('error', () => {});
        res.destroy();
    }
    if (req) {
        req.on('error', () => {});
        if (!req.destroyed) {
            req.destroy(err);
        }
    }
}
const BODY_HEADER_NAMES = ['content-length', 'content-type', 'transfer-encoding', 'content-encoding'];
const CROSS_ORIGIN_STRIPPED_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'host']);

/**
 * Checks whether a header map contains a given header name (case-insensitive).
 *
 * @param {Object} headers
 * @param {string} targetName
 * @returns {boolean}
 */
function hasHeader(headers, targetName) {
    const lower = targetName.toLowerCase();
    return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

/**
 * Returns a shallow copy of headers with the specified lowercase header names removed.
 *
 * @param {Object} headers
 * @param {Set<string>|string[]} namesToStrip
 * @returns {Object}
 */
function stripHeaders(headers, namesToStrip) {
    const stripSet = namesToStrip instanceof Set
        ? namesToStrip
        : new Set(namesToStrip.map((n) => n.toLowerCase()));
    const result = {};
    for (const [key, value] of Object.entries(headers)) {
        if (!stripSet.has(key.toLowerCase())) {
            result[key] = value;
        }
    }
    return result;
}

/**
 * Converts request `body` or `json` options into a UTF-8 Buffer and applies default
 * Content-Type / Content-Length headers when absent.
 *
 * @param {*} body
 * @param {*} json
 * @param {Object} headers
 * @returns {{ payload: Buffer|null, headers: Object }}
 */
function preparePayload(body, json, headers) {
    const nextHeaders = { ...headers };

    if (body !== undefined && json !== undefined) {
        throw new Error('JsFetch options cannot specify both "body" and "json".');
    }

    let payload = null;
    if (json !== undefined) {
        const serialized = JSON.stringify(json);
        if (serialized === undefined) {
            throw new Error('JsFetch option "json" must be JSON-serializable.');
        }
        payload = Buffer.from(serialized, 'utf8');
        if (!hasHeader(nextHeaders, 'content-type')) {
            nextHeaders['content-type'] = 'application/json';
        }
    } else if (body !== undefined && body !== null) {
        if (Buffer.isBuffer(body)) {
            payload = body;
        } else if (typeof body === 'string') {
            payload = Buffer.from(body, 'utf8');
        } else if (body instanceof URLSearchParams) {
            payload = Buffer.from(body.toString(), 'utf8');
            if (!hasHeader(nextHeaders, 'content-type')) {
                nextHeaders['content-type'] = 'application/x-www-form-urlencoded';
            }
        } else if (body instanceof Uint8Array) {
            payload = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
        } else {
            throw new Error('JsFetch option "body" must be a string, Buffer, Uint8Array, or URLSearchParams.');
        }
    }

    if (payload !== null && !hasHeader(nextHeaders, 'content-length') && !hasHeader(nextHeaders, 'transfer-encoding')) {
        nextHeaders['content-length'] = payload.length;
    }

    return { payload, headers: nextHeaders };
}

export default class JsFetch {
    #response;
    #responseText = null;
    #responseByteLength = null;
    #url;
    #finalUrl;
    #redirectChain = [];
    #options = {};
    #ip = null;
    #startTime = null;
    #endTime = null;
    #tlsInfo = null;
    #activeReq = null;
    #activeRes = null;
    #bodyConsumed = false;
    #closed = false;
    #deadlineAt = null;
    #deadlineTimer = null;
    #deadlineError = null;
    #cancelActive = null;
    
    // Timings breakdown
    #timings = {
        dnsLookup: null,
        tcpConnection: null,
        tlsHandshake: null,
        firstByte: null,
        download: null,
        total: null
    };

    /**
     * @returns {string}
     */
    getUrl() {
        return this.#url;
    }

    /**
     * @returns {string|null}
     */
    getIp() {
        return this.#ip;
    }

    /**
     * @returns {Object}
     */
    getOptions() {
        return this.#options;
    }

    /**
     * @param {string} url
     * @param {Object|string} [options]
     */
    constructor(url, options = {}) {
        this.#url = url;
        this.#finalUrl = url;
        if (typeof options === 'string') {
            this.#options = { ip: options };
            this.#ip = options;
        } else if (options && typeof options === 'object') {
            this.#options = { ...options };
            this.#ip = options.ip || null;
        }

        if (this.#options.body !== undefined && this.#options.json !== undefined) {
            throw new Error('JsFetch options cannot specify both "body" and "json".');
        }

        if (this.#options.followRedirects && this.#options.maxRedirects !== undefined) {
            if (!Number.isInteger(this.#options.maxRedirects) || this.#options.maxRedirects < 0) {
                throw new Error('JsFetch option "maxRedirects" must be a non-negative integer.');
            }
        }

        if (this.#options.maxResponseBytes !== undefined && this.#options.maxResponseBytes !== null) {
            if (!Number.isInteger(this.#options.maxResponseBytes) || this.#options.maxResponseBytes <= 0) {
                throw new Error('JsFetch option "maxResponseBytes" must be a positive integer or null.');
            }
        }

        if (this.#options.totalTimeout !== undefined && this.#options.totalTimeout !== null) {
            if (!Number.isInteger(this.#options.totalTimeout) || this.#options.totalTimeout <= 0) {
                throw new Error('JsFetch option "totalTimeout" must be a positive integer or null.');
            }
        }
    }

    #clearDeadlineTimer() {
        if (this.#deadlineTimer) {
            clearTimeout(this.#deadlineTimer);
            this.#deadlineTimer = null;
        }
    }

    #handleDeadlineExpired() {
        this.#deadlineTimer = null;
        const err = new Error('Request timed out');
        this.#deadlineError = err;

        if (this.#cancelActive) {
            const cancel = this.#cancelActive;
            this.#cancelActive = null;
            cancel(err);
            return;
        }

        const res = this.#activeRes;
        const req = this.#activeReq;
        this.#activeRes = null;
        this.#activeReq = null;
        destroyResources(res, req, err);
    }

    /**
     * Cancels any active request/deadline timer and destroys unread response streams.
     * Safe and idempotent when called before load$(), after body consumption, or multiple times.
     */
    close() {
        this.#closed = true;
        this.#clearDeadlineTimer();
        this.#cancelActive = null;

        const res = this.#activeRes && !this.#bodyConsumed ? this.#activeRes : null;
        const req = this.#activeReq;
        this.#activeRes = null;
        this.#activeReq = null;
        destroyResources(res, req);
    }

    /**
     * Performs a single HTTP/HTTPS request and recursively follows redirects when enabled.
     *
     * @param {Object} params
     * @param {string} params.targetUrl
     * @param {string} params.initialHostname
     * @param {string} params.method
     * @param {Object} params.headers
     * @param {Buffer|null} params.payload
     * @param {boolean} params.discardBody
     * @param {number|null} params.maxResponseBytes
     * @param {boolean} params.followRedirects
     * @param {number} params.maxRedirects
     * @param {number} params.redirectsRemaining
     * @param {Set<string>} params.visitedUrls
     * @param {Object} params.httpOptions
     * @returns {Promise<any>}
     */
    #performRequest$({
        targetUrl,
        initialHostname,
        method,
        headers,
        payload,
        discardBody,
        maxResponseBytes,
        followRedirects,
        maxRedirects,
        redirectsRemaining,
        visitedUrls,
        httpOptions
    }) {
        return new Promise((resolve, reject) => {
            if (this.#closed) {
                reject(new Error('Cannot load after JsFetch was closed.'));
                return;
            }
            if (this.#deadlineError) {
                reject(this.#deadlineError);
                return;
            }

            let urlObj;
            try {
                urlObj = new URL(targetUrl);
            } catch (err) {
                reject(err);
                return;
            }

            if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
                reject(new Error(`Unsupported protocol "${urlObj.protocol}" for URL "${targetUrl}".`));
                return;
            }

            let hopTimeout = httpOptions.timeout || 30000;
            if (this.#deadlineAt !== null) {
                const remaining = this.#deadlineAt - Date.now();
                if (remaining <= 0) {
                    reject(new Error('Request timed out'));
                    return;
                }
                hopTimeout = Math.min(hopTimeout, remaining);
            }

            const client = urlObj.protocol === 'https:' ? https : http;
            const requestOptions = {
                agent: false,
                ...httpOptions,
                method,
                headers,
                timeout: hopTimeout
            };

            if (this.#ip && urlObj.hostname.toLowerCase() === initialHostname) {
                const ip = this.#ip;
                requestOptions.lookup = (hostname, opts, callback) => {
                    const cb = typeof opts === 'function' ? opts : callback;
                    const lookupOpts = typeof opts === 'object' && opts !== null ? opts : {};
                    const family = net.isIP(ip) || 4;

                    setImmediate(() => {
                        if (lookupOpts.all) {
                            cb(null, [{ address: ip, family }]);
                        } else {
                            cb(null, ip, family);
                        }
                    });
                };
            }

            this.#tlsInfo = null;
            const isFirstHop = this.#redirectChain.length === 0;
            const hopStartTime = Date.now();
            const req = client.request(targetUrl, requestOptions);
            let settled = false;
            let redirecting = false;

            const rejectHop = (err) => {
                if (settled || redirecting) return;
                settled = true;
                this.#clearDeadlineTimer();
                this.#activeRes = null;
                this.#activeReq = null;
                this.#cancelActive = null;
                reject(err);
            };

            this.#activeReq = req;
            this.#cancelActive = (err) => {
                if (settled || redirecting) return;
                settled = true;
                this.#clearDeadlineTimer();
                const res = this.#activeRes;
                this.#activeRes = null;
                this.#activeReq = null;
                destroyResources(res, req, err);
                reject(err);
            };

            req.on('socket', (socket) => {
                if (!isFirstHop) return;
                socket.on('lookup', () => {
                    this.#timings.dnsLookup = Date.now() - hopStartTime;
                });
                socket.on('connect', () => {
                    this.#timings.tcpConnection = Date.now() - hopStartTime - (this.#timings.dnsLookup || 0);
                });
                socket.on('secureConnect', () => {
                    this.#timings.tlsHandshake = Date.now() - hopStartTime - (this.#timings.dnsLookup || 0) - (this.#timings.tcpConnection || 0);
                    this.#tlsInfo = extractTlsInfo(socket);
                });
            });

            req.on('response', (res) => {
                if (settled || redirecting) {
                    res.on('error', () => {});
                    res.destroy();
                    return;
                }

                if (urlObj.protocol === 'https:' && !this.#tlsInfo && res.socket && typeof res.socket.getPeerCertificate === 'function') {
                    this.#tlsInfo = extractTlsInfo(res.socket);
                }

                if (followRedirects && REDIRECT_STATUS_CODES.has(res.statusCode) && res.headers.location) {
                    redirecting = true;
                    this.#activeReq = null;
                    this.#activeRes = null;
                    this.#cancelActive = null;
                    res.on('error', () => {});
                    res.resume();

                    let nextUrlObj;
                    try {
                        nextUrlObj = new URL(res.headers.location.toString(), targetUrl);
                    } catch {
                        this.#clearDeadlineTimer();
                        reject(new Error(`Invalid redirect Location header "${res.headers.location}" from "${targetUrl}".`));
                        return;
                    }

                    const nextUrl = nextUrlObj.toString();
                    if (nextUrlObj.protocol !== 'http:' && nextUrlObj.protocol !== 'https:') {
                        this.#clearDeadlineTimer();
                        reject(new Error(`Unsupported redirect protocol "${nextUrlObj.protocol}" at "${nextUrl}".`));
                        return;
                    }

                    this.#redirectChain.push({
                        url: targetUrl,
                        statusCode: res.statusCode,
                        location: nextUrl
                    });

                    if (visitedUrls.has(nextUrl)) {
                        this.#clearDeadlineTimer();
                        reject(new Error(`Redirect loop detected at "${nextUrl}".`));
                        return;
                    }

                    if (redirectsRemaining <= 0) {
                        this.#clearDeadlineTimer();
                        reject(new Error(`Exceeded maximum redirects (${maxRedirects}) at "${nextUrl}".`));
                        return;
                    }

                    visitedUrls.add(nextUrl);

                    const upperMethod = method.toUpperCase();
                    const switchToGet = res.statusCode === 303
                        || ((res.statusCode === 301 || res.statusCode === 302) && upperMethod === 'POST');
                    const nextMethod = switchToGet ? 'GET' : method;
                    const nextPayload = switchToGet ? null : payload;
                    let nextHeaders = switchToGet
                        ? stripHeaders(headers, BODY_HEADER_NAMES)
                        : { ...headers };

                    if (nextUrlObj.origin !== urlObj.origin) {
                        nextHeaders = stripHeaders(nextHeaders, CROSS_ORIGIN_STRIPPED_HEADERS);
                    }

                    this.#performRequest$({
                        targetUrl: nextUrl,
                        initialHostname,
                        method: nextMethod,
                        headers: nextHeaders,
                        payload: nextPayload,
                        discardBody,
                        maxResponseBytes,
                        followRedirects,
                        maxRedirects,
                        redirectsRemaining: redirectsRemaining - 1,
                        visitedUrls,
                        httpOptions
                    }).then(resolve, reject);
                    return;
                }

                this.#finalUrl = targetUrl;
                const firstByteTime = Date.now() - this.#startTime;
                if (isFirstHop) {
                    this.#timings.firstByte = firstByteTime - (this.#timings.dnsLookup || 0) - (this.#timings.tcpConnection || 0) - (this.#timings.tlsHandshake || 0);
                } else {
                    this.#timings.firstByte = Date.now() - hopStartTime;
                }

                if (discardBody) {
                    let byteLength = 0;
                    this.#activeRes = res;
                    const wrappedResponse = {
                        statusCode: res.statusCode,
                        headers: res.headers,
                        text: async () => ''
                    };

                    const finishSuccess = () => {
                        if (!settled) {
                            settled = true;
                            this.#bodyConsumed = true;
                            this.#clearDeadlineTimer();
                            this.#activeRes = null;
                            this.#activeReq = null;
                            this.#cancelActive = null;
                            this.#responseByteLength = byteLength;
                            this.#endTime = Date.now();
                            this.#timings.download = this.#endTime - this.#startTime - firstByteTime;
                            this.#timings.total = this.#endTime - this.#startTime;
                            resolve(wrappedResponse);
                        }
                    };

                    this.#cancelActive = (err) => {
                        if (!settled) {
                            settled = true;
                            this.#clearDeadlineTimer();
                            this.#activeRes = null;
                            this.#activeReq = null;
                            destroyResources(res, req, err);
                            reject(err);
                        }
                    };

                    res.on('data', (chunk) => {
                        byteLength += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
                    });

                    res.on('error', (err) => {
                        if (!settled) {
                            settled = true;
                            this.#clearDeadlineTimer();
                            this.#activeRes = null;
                            this.#activeReq = null;
                            this.#cancelActive = null;
                            destroyResources(res, req);
                            reject(err);
                        }
                    });

                    res.on('end', finishSuccess);

                    res.on('close', () => {
                        if (!settled) {
                            if (res.complete) {
                                finishSuccess();
                            } else {
                                settled = true;
                                this.#clearDeadlineTimer();
                                this.#activeRes = null;
                                this.#activeReq = null;
                                this.#cancelActive = null;
                                reject(new Error('Response stream closed prematurely'));
                            }
                        }
                    });

                    res.resume();
                    return;
                }

                settled = true;
                this.#activeRes = res;
                this.#cancelActive = null;

                let preReadError = null;
                const onPreReadError = (err) => {
                    preReadError = err;
                };
                res.on('error', onPreReadError);

                const wrappedResponse = {
                    statusCode: res.statusCode,
                    headers: res.headers,
                    text: () => {
                        res.off('error', onPreReadError);
                        if (this.#deadlineError) {
                            return Promise.reject(this.#deadlineError);
                        }
                        if (this.#closed) {
                            return Promise.reject(new Error('Cannot read response body after JsFetch was closed.'));
                        }
                        if (preReadError) {
                            return Promise.reject(preReadError);
                        }
                        if (res.destroyed && !res.complete) {
                            return Promise.reject(new Error('Response stream closed prematurely'));
                        }

                        return new Promise((resolveBody, rejectBody) => {
                            const chunks = [];
                            let bodySettled = false;
                            let totalBytes = 0;

                            const cleanupBody = () => {
                                this.#clearDeadlineTimer();
                                this.#activeRes = null;
                                this.#activeReq = null;
                                this.#cancelActive = null;
                            };

                            this.#cancelActive = (err) => {
                                if (bodySettled) return;
                                bodySettled = true;
                                cleanupBody();
                                destroyResources(res, req, err);
                                rejectBody(err);
                            };

                            res.on('data', (chunk) => {
                                if (bodySettled) return;
                                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                                totalBytes += buf.length;
                                if (maxResponseBytes !== null && totalBytes > maxResponseBytes) {
                                    bodySettled = true;
                                    cleanupBody();
                                    destroyResources(res, req);
                                    rejectBody(new Error(`Response body exceeded maximum allowed size of ${maxResponseBytes} bytes.`));
                                    return;
                                }
                                chunks.push(buf);
                            });
                            res.on('end', () => {
                                if (bodySettled) return;
                                bodySettled = true;
                                this.#bodyConsumed = true;
                                cleanupBody();
                                const buf = Buffer.concat(chunks);
                                this.#responseByteLength = buf.length;
                                this.#endTime = Date.now();
                                this.#timings.download = this.#endTime - this.#startTime - firstByteTime;
                                this.#timings.total = this.#endTime - this.#startTime;
                                resolveBody(buf.toString('utf8'));
                            });
                            res.on('error', (err) => {
                                if (!bodySettled) {
                                    bodySettled = true;
                                    cleanupBody();
                                    destroyResources(res, req);
                                    rejectBody(err);
                                }
                            });
                            res.on('close', () => {
                                if (!bodySettled && !res.complete) {
                                    bodySettled = true;
                                    cleanupBody();
                                    rejectBody(new Error('Response stream closed prematurely'));
                                }
                            });
                        });
                    }
                };

                resolve(wrappedResponse);
            });

            req.on('error', (err) => {
                rejectHop(err);
            });

            req.on('timeout', () => {
                if (this.#bodyConsumed || redirecting) {
                    return;
                }
                const err = new Error('Request timed out');
                if (this.#cancelActive) {
                    this.#deadlineError = err;
                    this.#clearDeadlineTimer();
                    const cancel = this.#cancelActive;
                    this.#cancelActive = null;
                    cancel(err);
                    return;
                }
                if (settled) {
                    this.#deadlineError = err;
                    this.#clearDeadlineTimer();
                    const res = this.#activeRes;
                    this.#activeRes = null;
                    this.#activeReq = null;
                    destroyResources(res, req, err);
                    return;
                }
                req.destroy(err);
            });

            if (payload !== null) {
                req.end(payload);
            } else {
                req.end();
            }
        });
    }

    /**
     * @returns {Promise<any>}
     */
    async load$() {
        if (!this.#response) {
            if (this.#closed) {
                throw new Error('Cannot load after JsFetch was closed.');
            }

            this.#startTime = Date.now();
            this.#redirectChain = [];
            this.#finalUrl = this.#url;
            this.#bodyConsumed = false;
            this.#deadlineError = null;
            this.#deadlineAt = null;
            this.#clearDeadlineTimer();

            const {
                ip: _ip,
                discardBody = false,
                maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
                totalTimeout,
                body,
                json,
                followRedirects = false,
                maxRedirects = 10,
                ...httpOptions
            } = this.#options;

            const effectiveTimeout = httpOptions.timeout || 30000;
            const effectiveTotalTimeout = totalTimeout === undefined ? effectiveTimeout : totalTimeout;

            if (effectiveTotalTimeout !== null) {
                this.#deadlineAt = this.#startTime + effectiveTotalTimeout;
                this.#deadlineTimer = setTimeout(() => this.#handleDeadlineExpired(), effectiveTotalTimeout);
                if (typeof this.#deadlineTimer.unref === 'function') {
                    this.#deadlineTimer.unref();
                }
            }

            const initialUrlObj = new URL(this.#url);
            const method = (httpOptions.method || 'GET').toUpperCase();
            const baseHeaders = {
                'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
                ...(httpOptions.headers || {})
            };

            const { payload, headers } = preparePayload(body, json, baseHeaders);
            const visitedUrls = new Set([initialUrlObj.toString()]);

            try {
                this.#response = await this.#performRequest$({
                    targetUrl: this.#url,
                    initialHostname: initialUrlObj.hostname.toLowerCase(),
                    method,
                    headers,
                    payload,
                    discardBody,
                    maxResponseBytes,
                    followRedirects: Boolean(followRedirects),
                    maxRedirects,
                    redirectsRemaining: maxRedirects,
                    visitedUrls,
                    httpOptions
                });
            } catch (err) {
                this.#clearDeadlineTimer();
                this.#activeReq = null;
                this.#activeRes = null;
                this.#cancelActive = null;
                throw err;
            }
        }

        return this.#response;
    }

    /**
     * @returns {Object|null}
     */
    getTimings() {
        return this.#timings;
    }

    /**
     * @returns {Promise<{authorized: boolean, authorizationError: string|null, protocol: string|null, cipher: Object|null, certificate: Object|null}|null>}
     */
    async getTlsInfo$() {
        await this.load$();
        return this.#tlsInfo;
    }

    /**
     * @returns {Promise<string>}
     */
    async getFinalUrl$() {
        await this.load$();
        return this.#finalUrl;
    }

    /**
     * @returns {Promise<Array<{url: string, statusCode: number, location: string}>>}
     */
    async getRedirectChain$() {
        await this.load$();
        return [...this.#redirectChain];
    }

    /**
     * @returns {Promise<number>}
     */
    async getResponseByteLength$() {
        await this.getResponseText$();
        return this.#responseByteLength;
    }

    /**
     * @returns {Promise<number>}
     */
    async getLoadTimeMs$() {
        // To get the full load time including body download, we MUST trigger body download if it hasn't happened.
        // But if someone just wants load time without body? JsFetch typically consumes body eventually for HasText.
        // For accurate total load time, we should await the text.
        await this.getResponseText$();
        return this.#endTime - this.#startTime;
    }

    /**
     * @returns {Promise<number>}
     */
    async getResponseStatusCode$() {
        const resp = await this.load$();
        return resp.statusCode;
    }

    /**
     * @returns {Promise<Object>}
     */
    async getResponseHeaders$() {
        const resp = await this.load$();
        return resp.headers;
    }

    /**
     * @returns {Promise<string>}
     */
    async getResponseMimeType$() {
        const headers = await this.getResponseHeaders$();
        const contentType = headers ? (headers['content-type'] || headers['Content-Type'] || '') : '';
        return contentType.split(';')[0].trim().toLowerCase();
    }

    /**
     * @returns {Promise<string>}
     */
    async getResponseText$() {
        if (this.#responseText === null) {
            const resp = await this.load$();
            this.#responseText = await resp.text();
        }
        return this.#responseText;
    }
}
