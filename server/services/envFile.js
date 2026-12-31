/**
 * Keeps the keys in the .env file of the project, and in use right away
 */

import fs from 'fs';
import { fileURLToPath } from 'url';

const FILE = process.env.FASTFRWD_ENV_FILE || fileURLToPath(new URL('../../.env', import.meta.url));

function change(name, line) {
  const lines = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf-8').split(/\r?\n/) : [];
  const at = lines.findIndex((entry) => entry.startsWith(`${name}=`));
  const others = lines.filter((entry) => !entry.startsWith(`${name}=`));
  if (line) {
    if (at >= 0) others.splice(at, 0, line);
    else others.splice(others.findLastIndex((entry) => entry.trim()) + 1, 0, line);
  }
  const text = others.join('\n').replace(/\n*$/, '\n');
  fs.writeFileSync(FILE, text === '\n' ? '' : text, { mode: 0o600 }); // only a new file gets the mode
}

export function saveSetting(name, value) {
  change(name, `${name}=${value}`);
  process.env[name] = value;
}

export function removeSetting(name) {
  change(name);
  delete process.env[name];
}
