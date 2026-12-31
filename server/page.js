/**
 * Shows the finished page, which "npm start" packs into the dist folder.
 * With "npm run dev" Vite shows the page instead, and this is not used.
 */

import express from 'express';
import fs from 'fs';
import { join } from 'path';

export function showPage(app, folder) {
  const page = join(folder, 'index.html');

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(express.static(folder));
  // Addresses like /chat/<id> are made up by the page itself. A dot means a file, and that one is missing.
  app.get(/^[^.]*$/, (req, res) => {
    if (fs.existsSync(page)) res.sendFile(page);
    else res.status(503).type('text').send('The page is not ready yet. Stop FastFrwd and start it with: npm start');
  });
}
