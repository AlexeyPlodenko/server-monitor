import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_DELAY_BETWEEN_REQUESTS_MS,
    DEFAULT_MAX_ATTEMPTS,
    DEFAULT_MAX_FAILURES,
    matchesStatusCode,
    normalizeDelayBetweenRequestsMs,
    normalizeMaxAttempts,
    normalizeMaxFailures,
    normalizeStatusCodePatterns
} from './statusCodePattern.js';

describe('statusCodePattern', () => {
    it('exports expected defaults', () => {
        assert.equal(DEFAULT_MAX_FAILURES, 5);
        assert.equal(DEFAULT_DELAY_BETWEEN_REQUESTS_MS, 3000);
        assert.equal(DEFAULT_MAX_ATTEMPTS, 2);
    });

    it('normalizes exact integers, numeric strings, and wildcard patterns with deduplication', () => {
        assert.deepEqual(normalizeStatusCodePatterns(undefined, { defaultValue: [200] }), [200]);
        assert.equal(normalizeStatusCodePatterns(null, { defaultValue: null }), null);
        assert.deepEqual(normalizeStatusCodePatterns(200), [200]);
        assert.deepEqual(normalizeStatusCodePatterns('502'), [502]);
        assert.deepEqual(normalizeStatusCodePatterns(['5XX', '5xx', '50X', '50x', '502', 502, '20x']), ['5xx', '50x', 502, '20x']);
    });

    it('rejects invalid status code patterns', () => {
        for (const invalid of [99, 600, 502.5, '6xx', '5x0', 'xxx', '', [], ['5xx', 'bad']]) {
            assert.throws(
                () => normalizeStatusCodePatterns(invalid, { optionName: 'maxFailureStatusCodes' }),
                /maxFailureStatusCodes/
            );
        }
    });

    it('matches exact codes, Nxx, and NMx wildcard patterns and rejects non-integers', () => {
        assert.equal(matchesStatusCode(200, [200]), true);
        assert.equal(matchesStatusCode(204, [200]), false);

        assert.equal(matchesStatusCode(500, ['5xx']), true);
        assert.equal(matchesStatusCode(599, ['5xx']), true);
        assert.equal(matchesStatusCode(499, ['5xx']), false);

        assert.equal(matchesStatusCode(500, ['50x']), true);
        assert.equal(matchesStatusCode(509, ['50x']), true);
        assert.equal(matchesStatusCode(510, ['50x']), false);

        assert.equal(matchesStatusCode(204, ['2xx']), true);
        assert.equal(matchesStatusCode(null, ['5xx']), false);
        assert.equal(matchesStatusCode(undefined, ['5xx']), false);
        assert.equal(matchesStatusCode(502, null), false);
    });

    it('normalizes and validates maxFailures, delayBetweenRequestsMs, and maxAttempts', () => {
        assert.equal(normalizeMaxFailures(undefined), 5);
        assert.equal(normalizeMaxFailures(0), null);
        assert.equal(normalizeMaxFailures(null), null);
        assert.equal(normalizeMaxFailures(3), 3);
        for (const invalid of [-1, 1.5, '5']) {
            assert.throws(() => normalizeMaxFailures(invalid), /maxFailures/);
        }

        assert.equal(normalizeDelayBetweenRequestsMs(undefined), 3000);
        assert.equal(normalizeDelayBetweenRequestsMs(0), 0);
        assert.throws(() => normalizeDelayBetweenRequestsMs(-1), /delayBetweenRequestsMs/);

        assert.equal(normalizeMaxAttempts(undefined), 2);
        assert.equal(normalizeMaxAttempts(1), 1);
        assert.throws(() => normalizeMaxAttempts(0), /maxAttempts/);
    });
});
