/**
 * The YouTube links added before, newest first. Kept when their session is deleted.
 */

import fs from 'fs';
import { join } from 'path';
import { DATA_DIR } from './dataDir.js';
import { parseYoutubeLink } from '../../src/youtubeLink.js';

const FILE = join(DATA_DIR, 'history.json');

let links = []; // { id, url, title, videos, addedAt }
try {
  if (fs.existsSync(FILE)) links = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
} catch (err) {
  console.warn(`Skipped the saved video history: ${err.message}`);
}

function save() {
  // Rename last, so a crash cannot leave a half-written file
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(links));
  fs.renameSync(`${FILE}.tmp`, FILE);
}

export const listHistory = () => links;

// A link added again moves to the top
export function addToHistory(link, { title, videos }) {
  const { videoId, playlistId } = parseYoutubeLink(link) || {};
  const id = playlistId || videoId;
  if (!id) return;
  const url = playlistId ? `https://www.youtube.com/playlist?list=${id}` : `https://www.youtube.com/watch?v=${id}`;
  links = [{ id, url, title, videos, addedAt: new Date().toISOString() }, ...links.filter((other) => other.id !== id)];
  save();
}

export function removeFromHistory(id) {
  const rest = links.filter((link) => link.id !== id);
  if (rest.length === links.length) return false;
  links = rest;
  save();
  return true;
}
