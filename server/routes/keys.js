/**
 * Keys of the AI providers. Only for this computer, see access.js.
 */

import { Router } from 'express';
import { URL_NAME, fetchModels, forgetModels, isLocalUrl, keyName, parseProvider, providers, testKey } from '../services/providers.js';
import { removeSetting, saveSetting } from '../services/envFile.js';

const router = Router();

router.param('id', (req, res, next, id) => {
  if (Object.hasOwn(providers, id)) next();
  else res.status(404).json({ error: 'Unknown provider' });
});

// The address up to /v1, however it was copied. Null when a key would travel in the open.
function cleanUrl(text) {
  if (!URL.canParse(text) || /\s/.test(text)) return null;
  const { protocol, origin, pathname } = new URL(text);
  if (protocol !== 'https:' && !(protocol === 'http:' && isLocalUrl(text))) return null;
  return origin + pathname.replace(/(\/chat\/completions)?\/*$/, '');
}

// Without a chosen model, the first of the list has to do
async function testWithFirst(provider) {
  try {
    const [model] = await fetchModels(provider);
    return model ? { ...await testKey({ ...provider, model }), model } : { outcome: 'problem' };
  } catch (err) {
    return { outcome: err.outcome || 'problem' };
  }
}

/**
 * POST /api/keys/:id  { key, url? }
 * Tests a key, and saves it unless the provider refuses it or cannot be asked
 */
router.post('/:id', async (req, res) => {
  const { id } = req.params;
  const key = String(req.body?.key || '').trim();
  const url = id === 'other' ? cleanUrl(String(req.body?.url || '').trim()) : undefined;
  if (url === null) return res.status(400).json({ error: 'This address does not work. It has to start with https://, or with http://localhost for an AI on this computer.' });
  if (!/^[\w.:+/=~-]{8,500}$/.test(key) && !(id === 'other' && !key)) {
    return res.status(400).json({ error: 'This does not look like a key. Copy it again, without spaces.' });
  }

  const result = await testWithFirst({ id, key, ...(url && { url }) });
  if (['invalid', 'unreachable', 'problem'].includes(result.outcome)) return res.json({ saved: false, ...result });

  try {
    if (url) saveSetting(URL_NAME, url);
    if (key) saveSetting(keyName(id), key);
    else removeSetting(keyName(id));
  } catch (err) {
    return res.status(500).json({ error: `Could not write the key to .env: ${err.message}` });
  }
  forgetModels(id);
  res.json({ saved: true, ...result });
});

/**
 * POST /api/keys/:id/test  { model? }
 */
router.post('/:id/test', async (req, res) => {
  const { id } = req.params;
  const provider = parseProvider(`${id}:${req.body?.model}`);
  if (req.body?.model && !provider) return res.status(400).json({ error: 'Unknown model' });
  forgetModels(id); // a test is also the way to get the list again
  res.json(await (req.body?.model ? testKey(provider) : testWithFirst({ id })));
});

router.delete('/:id', (req, res) => {
  try {
    removeSetting(keyName(req.params.id));
    if (req.params.id === 'other') removeSetting(URL_NAME);
  } catch (err) {
    return res.status(500).json({ error: `Could not remove the key from .env: ${err.message}` });
  }
  forgetModels(req.params.id);
  res.json({ success: true });
});

export default router;
