import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Pinger from "./lib/Pinger.js";
import Storage from "./lib/Storage.js";
import SqliteQueueStore from "./lib/queue/SqliteQueueStore.js";
import {d, info, error} from "./lib/helpers.js";

/**
 * @typedef {{name: string, url: string, ip?: string, options?: Object, requestOptions?: Object, runEveryMs: number, request: JsFetch, validators: AbstractValidator[]}} Test
 * @property {typeof JsFetch} request // Tells the IDE this can be "newed"
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testsDir = path.resolve(__dirname, '../tests');

const testsByFile = new Map();
const storage = new Storage();
await storage.init$();

const queueStore = new SqliteQueueStore(storage.getDb());
await queueStore.init$();

const app = new Pinger(storage, queueStore);

/**
 * Loads or reloads a specific test file.
 *
 * @param {string} filename
 */
async function loadTestFile(filename) {
    const filePath = path.join(testsDir, filename);

    if (!fs.existsSync(filePath)) {
        testsByFile.delete(filename);
        return;
    }

    try {
        // Use a cache-busting query parameter for ESM imports to allow reloading
        const fileUrl = pathToFileURL(filePath).href;
        const module = await import(`${fileUrl}?update=${Date.now()}`);
        const testData = module.default || module;
        testsByFile.set(filename, Array.isArray(testData) ? testData : [testData]);
    } catch (err) {
        error(`Failed to load test file "${filename}": ${err.message}`);
    }
}

/**
 * Updates the Pinger instance with the current set of tests from all files.
 */
function updateAppTests() {
    const allTests = Array.from(testsByFile.values()).flat();
    app.setTests(allTests);
}

/**
 * Initial load of all tests in the directory.
 */
async function loadAllTests() {
    if (!fs.existsSync(testsDir)) {
        return;
    }

    const files = fs.readdirSync(testsDir).filter(file => file.endsWith('.js'));
    await Promise.all(files.map(file => loadTestFile(file)));
}

// Initializing the app
await loadAllTests();
updateAppTests();
await app.loadState$();
app.start();

// Monitor tests directory for changes
let reloadTimeout;
const watcher = fs.existsSync(testsDir)
    ? fs.watch(testsDir, (eventType, filename) => {
        if (!filename || filename.endsWith('.js')) {
            clearTimeout(reloadTimeout);
            reloadTimeout = setTimeout(async () => {
                if (filename) {
                    info(`Test file change detected: ${filename} (${eventType}). Reloading...`);
                    await loadTestFile(filename);
                } else {
                    info(`Changes detected in tests directory. Reloading all tests...`);
                    await loadAllTests();
                }
                updateAppTests();
            }, 200);
        }
    })
    : null;

if (watcher) {
    watcher.on('error', (err) => {
        error(`Tests directory watcher error: ${err.message}`);
    });
}

let isShuttingDown = false;
let pendingExitCode = 0;
async function shutdown(signal, exitCode = 0) {
    if (exitCode !== 0) {
        pendingExitCode = exitCode;
    }
    if (isShuttingDown) return;
    isShuttingDown = true;

    clearTimeout(reloadTimeout);
    if (watcher) {
        watcher.close();
    }

    info(`Received ${signal}. Shutting down...`);
    try {
        await app.cleanup();
    } catch (err) {
        error(`Error during shutdown cleanup: ${err.message}`);
        pendingExitCode = 1;
    }
    process.exit(pendingExitCode);
}

['SIGINT', 'SIGTERM'].forEach(signal => {
    process.on(signal, () => {
        shutdown(signal, 0);
    });
});

process.on('uncaughtException', (err) => {
    error(`Uncaught exception: ${err && err.stack ? err.stack : err}`);
    shutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason) => {
    const details = reason instanceof Error && reason.stack ? reason.stack : String(reason);
    error(`Unhandled promise rejection: ${details}`);
    shutdown('unhandledRejection', 1);
});
