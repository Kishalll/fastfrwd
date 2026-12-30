import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

// Import this before anything that loads the vector store.
// Tests clear all sources, so they must never use the real data folder.
process.env.FASTFRWD_DATA_DIR = fs.mkdtempSync(join(os.tmpdir(), 'fastfrwd-test-'));
process.on('exit', () => fs.rmSync(process.env.FASTFRWD_DATA_DIR, { recursive: true, force: true }));
