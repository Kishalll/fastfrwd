/**
 * Who may use the server. It adds the saved API key by itself and has no accounts,
 * so normally that is only this computer. "npm run share" lets in who knows the password.
 */

import { createHash, timingSafeEqual } from 'crypto';

const hash = (text) => createHash('sha256').update(text).digest();

function hostOf(url) {
  try {
    return new URL(url);
  } catch {
    return {};
  }
}

const isLocal = (url) => ['localhost', '127.0.0.1', '[::1]'].includes(hostOf(url).hostname);

// What a friend can open, everything else is only for this computer. The key is not in the list.
const SHARED = [/^\/api\/(sessions|history|engines|config|health)(\/|$)/, /^\/(?!api|mcp)/];
const NOT_SHARED = /api-key/i;

function isShared(path) {
  try {
    const plain = decodeURIComponent(path);
    return SHARED.some((pattern) => pattern.test(plain)) && !NOT_SHARED.test(plain);
  } catch {
    return false;
  }
}

function knowsPassword({ authorization = '' }, password) {
  const [, login = ''] = /^Basic (.+)$/i.exec(authorization) || [];
  const given = Buffer.from(login, 'base64').toString().replace(/^[^:]*:/, '');
  return timingSafeEqual(hash(given), hash(password));
}

/**
 * @param {string} [password] lets in requests from outside that carry it
 */
export function guard(password) {
  return (req, res, next) => {
    const { origin, host } = req.headers;
    // A website can let its own name point here, and a tunnel can claim to be localhost
    const isHere = isLocal(`http://${host}`) && !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-for'];
    if (isHere) {
      if (!origin || isLocal(origin)) return next();
      return res.status(403).json({ error: 'Requests from other sites are not allowed' });
    }

    if (!password) return res.status(403).json({ error: 'FastFrwd only opens on this computer' });
    if (!knowsPassword(req.headers, password)) {
      return res.status(401).set('WWW-Authenticate', 'Basic realm="FastFrwd", charset="UTF-8"').send('Wrong password');
    }
    if (origin && hostOf(origin).host !== host) return res.status(403).json({ error: 'Requests from other sites are not allowed' });
    if (!isShared(req.path)) return res.status(403).json({ error: 'Only the owner can do this, on their own computer' });
    next();
  };
}
