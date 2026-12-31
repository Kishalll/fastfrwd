import express from 'express';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';
import { randomBytes } from 'crypto';
import { CHAT_MODEL, checkKey, isKeyRejected } from './services/nvidia.js';

import sessionRoutes from './routes/sessions.js';
import mcpRoutes from './routes/mcp.js';
import historyRoutes from './routes/history.js';
import { listAgents } from './services/agents.js';
import { showPage } from './page.js';
import { guard } from './access.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PORT = process.env.PORT || 3001;
const ROOT_ENV_PATH = join(__dirname, '..', '.env');
const KEY_HEALTH_CACHE_MS = 60 * 1000;

let keyHealthCache = {
  key: null,
  checkedAt: 0,
  isValid: false,
  reason: null,
};

// Ensure data directory exists
const dataDir = join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const app = express();

// "npm run share" makes up a password that is gone after a restart
const sharePassword = process.argv.includes('--share') ? randomBytes(9).toString('base64url') : undefined;
app.use(guard(sharePassword));
app.use(express.json({ limit: '50mb' }));

function upsertEnvKey(filePath, key, value) {
  const line = `${key}=${value}`;
  const hasFile = fs.existsSync(filePath);
  const current = hasFile ? fs.readFileSync(filePath, 'utf-8') : '';
  const lines = current ? current.split(/\r?\n/) : [];

  let replaced = false;
  const updated = lines.map((entry) => {
    if (entry.startsWith(`${key}=`)) {
      replaced = true;
      return line;
    }
    return entry;
  });

  if (!replaced) {
    if (updated.length > 0 && updated[updated.length - 1].trim() !== '') updated.push('');
    updated.push(line);
  }

  const text = updated.join('\n').replace(/\n*$/, '\n');
  fs.writeFileSync(filePath, text, 'utf-8');
}

function removeEnvKey(filePath, key) {
  if (!fs.existsSync(filePath)) return;
  const current = fs.readFileSync(filePath, 'utf-8');
  const lines = current ? current.split(/\r?\n/) : [];
  const filtered = lines.filter((entry) => !entry.startsWith(`${key}=`));
  const text = filtered.join('\n').replace(/\n*$/, '\n');
  fs.writeFileSync(filePath, text, 'utf-8');
}

async function getServerKeyStatus(forceCheck = false) {
  const key = String(process.env.NVIDIA_API_KEY || '').trim();
  if (!key) {
    return { hasKey: false, isValid: false, keyPreview: null, reason: 'No API key configured' };
  }

  const now = Date.now();
  const canUseCache = !forceCheck && keyHealthCache.key === key && (now - keyHealthCache.checkedAt) < KEY_HEALTH_CACHE_MS;

  if (canUseCache) {
    return {
      hasKey: true,
      isValid: keyHealthCache.isValid,
      keyPreview: `nvapi-***${key.slice(-4)}`,
      reason: keyHealthCache.reason,
    };
  }

  try {
    await checkKey(key);
    keyHealthCache = {
      key,
      checkedAt: now,
      isValid: true,
      reason: null,
    };
  } catch (err) {
    if (!isKeyRejected(err)) {
      return {
        hasKey: true,
        isValid: true,
        keyPreview: `nvapi-***${key.slice(-4)}`,
        reason: err.status === 410 ? err.message : 'Could not check the key with NVIDIA right now',
      };
    }
    keyHealthCache = {
      key,
      checkedAt: now,
      isValid: false,
      reason: 'Configured API key is invalid or expired',
    };
  }

  return {
    hasKey: true,
    isValid: keyHealthCache.isValid,
    keyPreview: `nvapi-***${key.slice(-4)}`,
    reason: keyHealthCache.reason,
  };
}

// Middleware: inject API key from .env if not provided in request
app.use('/api', (req, res, next) => {
  if (req.body && (!req.body.apiKey || req.body.apiKey === '__env__') && process.env.NVIDIA_API_KEY) {
    req.body.apiKey = process.env.NVIDIA_API_KEY;
  }
  next();
});

// Save API key into root .env after validating it with NVIDIA API
app.post('/api/config/api-key', async (req, res) => {
  const key = String(req.body?.apiKey || '').trim();
  if (!key) return res.status(400).json({ error: 'NVIDIA API key is required' });

  try {
    await checkKey(key);
  } catch (err) {
    if (!isKeyRejected(err)) {
      return res.status(502).json({
        error: err.status === 410
          ? err.message
          : 'Could not check this key with NVIDIA right now, so it was not saved. Try again in a minute.',
        details: err.message,
      });
    }
    return res.status(400).json({
      error: 'API key is invalid or expired. Please enter a working key.',
      details: err.message,
    });
  }

  try {
    upsertEnvKey(ROOT_ENV_PATH, 'NVIDIA_API_KEY', key);
    process.env.NVIDIA_API_KEY = key;
    keyHealthCache = {
      key,
      checkedAt: Date.now(),
      isValid: true,
      reason: null,
    };
    return res.json({ success: true, keyPreview: `nvapi-***${key.slice(-4)}` });
  } catch (err) {
    return res.status(500).json({ error: `Failed to save key to .env: ${err.message}` });
  }
});

// Remove API key from root .env and runtime env
app.delete('/api/config/api-key', (req, res) => {
  try {
    removeEnvKey(ROOT_ENV_PATH, 'NVIDIA_API_KEY');
    delete process.env.NVIDIA_API_KEY;
    keyHealthCache = {
      key: null,
      checkedAt: Date.now(),
      isValid: false,
      reason: 'No API key configured',
    };
    return res.json({ success: true, hasKey: false });
  } catch (err) {
    return res.status(500).json({ error: `Failed to remove key from .env: ${err.message}` });
  }
});

// Routes
app.use('/api/sessions', sessionRoutes);
app.use('/api/history', historyRoutes);
app.use('/mcp', mcpRoutes);

// The model NVIDIA answers with, and the AI tools on this computer that can answer instead
app.get('/api/engines', async (req, res) => {
  res.json({ nvidiaModel: CHAT_MODEL, agents: await listAgents() });
});

// Config endpoint — tells frontend if key is configured and valid
app.get('/api/config', async (req, res) => {
  const config = await getServerKeyStatus(false);
  res.json(config);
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
console.log(`Found: ${tools.map(tool => tool.name).join(', ') || 'none, NVIDIA answers'}`);

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n🚀 FastFrwd is running. Open http://localhost:${PORT}\n`);
  if (sharePassword) {
    console.log(`Shared until you stop it. In another terminal run:\n\n  cloudflared tunnel --url http://localhost:${PORT}\n`);
    console.log(`Send your friend that link and this password (any name works): ${sharePassword}\n`);
  }
});
