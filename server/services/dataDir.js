import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// Saved sources and search models live here. Tests point it at a temp folder.
export const DATA_DIR = process.env.FASTFRWD_DATA_DIR
  || join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
