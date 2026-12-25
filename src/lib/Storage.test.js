import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Storage from './Storage.js';

describe('Storage', () => {
    let storage;

    beforeEach(async () => {
        storage = new Storage(':memory:');
        await storage.init$();
    });

    afterEach(async () => {
        await storage.close$();
    });

    it('initializes schema and saves/retrieves test states', async () => {
        const testStates = {
            'test-1': { lastCheckTime: 1690000000000, hash: 'abc123hash' },
            'test-2': { lastCheckTime: null, hash: 'def456hash' }
        };

        await storage.saveTestStates$(testStates);

        const loaded = await storage.getTestStates$();
        assert.deepEqual(loaded, testStates);
    });

    it('saves and retrieves application state JSON objects', async () => {
        const appState = { status: 'active', checksRun: 42 };

        await storage.saveAppState$('metrics', appState);

        const loaded = await storage.getAppState$('metrics');
        assert.deepEqual(loaded, appState);
    });

    it('returns null for non-existent app_state key', async () => {
        const loaded = await storage.getAppState$('unknown_key');
        assert.equal(loaded, null);
    });

    it('configures busy_timeout on in-memory databases', () => {
        const db = storage.getDb();
        assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
    });

    it('configures busy_timeout, WAL mode, and synchronous NORMAL on file-backed databases', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-monitor-storage-'));
        const dbPath = path.join(tempDir, 'state.db');
        const fileStorage = new Storage(dbPath);
        try {
            await fileStorage.init$();
            const db = fileStorage.getDb();
            assert.equal(db.pragma('busy_timeout', { simple: true }), 5000);
            assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
            assert.equal(db.pragma('synchronous', { simple: true }), 1);
        } finally {
            await fileStorage.close$();
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });
});
