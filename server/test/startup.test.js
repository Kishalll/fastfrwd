import { startServer } from './start-server.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('AI tools are checked once, before the server opens', async (t) => {
  const bin = fs.mkdtempSync(join(tmpdir(), 'fastfrwd-bin-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const log = join(bin, 'checks.log');
  fs.writeFileSync(join(bin, 'opencode'), `#!/bin/sh\necho check >> "${log}"\necho opencode/test-free\necho opencode/deepseek-v4.1-flash-free\necho opencode/paid\n`, { mode: 0o755 });

  const { port, stop } = await startServer({ env: { PATH: bin } });
  t.after(stop);
  const checks = () => fs.readFileSync(log, 'utf8').trim().split('\n').length;
  assert.equal(checks(), 1);

  for (let i = 0; i < 2; i++) {
    const { agents } = await (await fetch(`http://127.0.0.1:${port}/api/chat/engines`)).json();
    assert.deepEqual(agents, [{ id: 'opencode', name: 'OpenCode', models: ['opencode/deepseek-v4.1-flash-free', 'opencode/test-free'] }]);
  }
  assert.equal(checks(), 1);
});
