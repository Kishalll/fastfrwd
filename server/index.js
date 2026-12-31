import express from 'express';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';
import { randomBytes } from 'crypto';
import { isPaid, listProviders } from './services/providers.js';

import sessionRoutes from './routes/sessions.js';
import mcpRoutes from './routes/mcp.js';
import historyRoutes from './routes/history.js';
import keyRoutes from './routes/keys.js';
import { listAgents } from './services/agents.js';
import { showPage } from './page.js';
import { guard } from './access.js';

dotenv.config(process.env.FASTFRWD_ENV_FILE ? { path: process.env.FASTFRWD_ENV_FILE } : {});

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = process.env.PORT || 3001;

// Ensure data directory exists
const dataDir = join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const app = express();

// "npm run share" makes up a password that is gone after a restart
const sharePassword = process.argv.includes('--share') ? randomBytes(9).toString('base64url') : undefined;
app.use(guard(sharePassword));
app.use(express.json({ limit: '50mb' }));

// Routes
app.use('/api/sessions', sessionRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/keys', keyRoutes);
app.use('/mcp', mcpRoutes);

// Who can answer: the providers with a key, and the AI tools on this computer
app.get('/api/engines', async (req, res) => {
  const [list, agents] = await Promise.all([listProviders(), listAgents()]);
  if (!req.isGuest) return res.json({ providers: list, agents });
  // A friend does not spend the owner's money
  const free = list.filter(({ hasKey }) => hasKey).map(({ url, ...provider }) => ({ ...provider, models: provider.models.filter((model) => !isPaid({ id: provider.id, model })) }));
  res.json({ providers: free.filter(({ models }) => models.length > 0), agents });
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

showPage(app, join(__dirname, '..', 'dist')); // last, it takes every address that is left

// Ctrl+C or a closed terminal: exit properly, which also stops the AI tools
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit());

// The page opens once this is done, so its "Answer with" menu is complete from the start
console.log('Checking which AI tools are installed...');
const tools = await listAgents();
console.log(`Found: ${tools.map(tool => tool.name).join(', ') || 'none'}`);

listProviders(); // gets the lists of models, so the page does not wait for them

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n🚀 FastFrwd is running. Open http://localhost:${PORT}\n`);
  if (sharePassword) {
    console.log(`Shared until you stop it. In another terminal run:\n\n  cloudflared tunnel --url http://localhost:${PORT}\n`);
    console.log(`Send your friend that link and this password (any name works): ${sharePassword}\n`);
  }
});
