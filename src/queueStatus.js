import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import SqliteQueueStore from './lib/queue/SqliteQueueStore.js';
import { formatDate, now } from './lib/helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultDbPath = path.resolve(__dirname, '../state/state.db');

const DEFAULT_WATCH_INTERVAL_MS = 3000;
const MIN_WATCH_INTERVAL_MS = 250;
const MAX_WATCH_INTERVAL_MS = 2147483647;

/**
 * Parses CLI flags for queue status script.
 *
 * @param {string[]} argv
 * @returns {{ watch: boolean, intervalMs: number }}
 */
export function parseQueueStatusArgs(argv = []) {
    let watch = false;
    let intervalMs = DEFAULT_WATCH_INTERVAL_MS;

    for (const arg of argv) {
        if (arg === '--watch' || arg === '-w') {
            watch = true;
        } else if (arg.startsWith('--interval=')) {
            const raw = arg.slice('--interval='.length);
            const parsed = Number(raw);
            if (!/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < MIN_WATCH_INTERVAL_MS || parsed > MAX_WATCH_INTERVAL_MS) {
                throw new Error(`Invalid --interval value: expected an integer between ${MIN_WATCH_INTERVAL_MS} and ${MAX_WATCH_INTERVAL_MS} ms.`);
            }
            intervalMs = parsed;
        }
    }

    return { watch, intervalMs };
}

/**
 * Formats duration in milliseconds as a concise human-readable string (e.g. "21m 15s").
 *
 * @param {number} ms
 * @returns {string}
 */
function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.round(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
}

/**
 * Formats queue job status rows for CLI display.
 *
 * @param {Array<Object>} jobs
 * @returns {string}
 */
export function formatQueueStatus(jobs) {
    if (!jobs || jobs.length === 0) {
        return 'No queued jobs found.';
    }

    const blocks = jobs.map(job => {
        const completed = job.passedCount + job.failedCount;
        const pct = job.totalCount > 0 ? Math.round((completed / job.totalCount) * 100) : 0;
        const lines = [
            `Job #${job.id} [${job.status}] "${job.testName}" (${completed}/${job.totalCount} | ${pct}%)`,
            `  passed: ${job.passedCount} | failed: ${job.failedCount} | in_progress: ${job.inProgressCount} | pending: ${job.pendingCount} | skipped: ${job.skippedCount}`
        ];

        if (job.status === 'pending' || job.status === 'running') {
            const remaining = job.pendingCount + job.inProgressCount;
            const etaMs = remaining * Math.max(job.delayBetweenRequestsMs || 0, 1000);
            lines.push(`  eta: ~${formatDuration(etaMs)} (delay: ${job.delayBetweenRequestsMs}ms)`);
        }

        if (job.failedItems && job.failedItems.length > 0) {
            lines.push('  failures:');
            for (const item of job.failedItems) {
                lines.push(`    - ${item.url} (${item.errorMessage})`);
            }
            if (job.failedCount > job.failedItems.length) {
                lines.push(`    ...and ${job.failedCount - job.failedItems.length} more failing URLs.`);
            }
        }

        return lines.join('\n');
    });

    return blocks.join('\n\n');
}

/**
 * Opens state/state.db read-only for a single snapshot and closes it immediately
 * so WAL checkpointing is never blocked by a long-lived reader.
 *
 * @returns {Promise<string>}
 */
async function readQueueStatusText$() {
    if (!fs.existsSync(defaultDbPath)) {
        return 'No queued jobs found.';
    }

    const db = new Database(defaultDbPath, { readonly: true, fileMustExist: true });
    try {
        db.pragma('busy_timeout = 5000');
        const tables = db
            .prepare(`SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('queue_jobs', 'queue_items')`)
            .get();

        if (!tables || tables.count < 2) {
            return 'No queued jobs found.';
        }

        const queueStore = new SqliteQueueStore(db);
        const jobs = await queueStore.listJobsStatus$(10);
        return formatQueueStatus(jobs);
    } finally {
        db.close();
    }
}

async function main(argv) {
    const { watch, intervalMs } = parseQueueStatusArgs(argv);

    if (!watch) {
        console.log(await readQueueStatusText$());
        return;
    }

    let isRefreshing = false;
    let timer = null;
    const refreshSec = (intervalMs / 1000).toFixed(intervalMs % 1000 === 0 ? 0 : 1);

    const shutdown = () => {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);

    const render$ = async () => {
        if (isRefreshing) return;
        isRefreshing = true;
        try {
            const text = await readQueueStatusText$();
            if (process.stdout.isTTY) {
                process.stdout.write('\x1Bc');
            }
            console.log(`ServerMonitor Queue Status — updated ${formatDate(now())} (refresh: ${refreshSec}s, Ctrl+C to stop)`);
            console.log();
            console.log(text);
        } catch (err) {
            if (process.stdout.isTTY) {
                process.stdout.write('\x1Bc');
            }
            console.error(`Failed to read queue status: ${err.message}`);
        } finally {
            isRefreshing = false;
        }
    };

    await render$();

    timer = setInterval(() => {
        render$();
    }, intervalMs);
}

const isEntrypoint = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
    main(process.argv.slice(2)).catch(err => {
        console.error(`Failed to read queue status: ${err.message}`);
        process.exit(1);
    });
}
