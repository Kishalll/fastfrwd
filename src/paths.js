/**
 * The addresses of the pages. The ones inside a session name the session or the chat they show.
 */

const PLAIN = { home: '/', sessions: '/sessions', settings: '/settings', 'new-session': '/new-session' };
const OF_SESSION = { 'past-chats': 'chats', sources: 'sources', chat: 'new-chat' };

export function pathTo(name, { sessionId, chatId } = {}) {
  if (PLAIN[name]) return PLAIN[name];
  if (name === 'chat' && chatId) return `/chat/${chatId}`;
  return `/sessions/${sessionId}/${OF_SESSION[name]}`;
}

/**
 * @returns {{name: string, sessionId?: string, chatId?: string}|null} null for an address that is no page
 */
export function readPath(path) {
  const plain = Object.keys(PLAIN).find((name) => PLAIN[name] === path.replace(/(.)\/$/, '$1'));
  if (plain) return { name: plain };
  const [, chatId] = /^\/chat\/([\w-]+)\/?$/.exec(path) || [];
  if (chatId) return { name: 'chat', chatId };
  const [, sessionId, page] = /^\/sessions\/([\w-]+)\/([\w-]+)\/?$/.exec(path) || [];
  const name = Object.keys(OF_SESSION).find((key) => OF_SESSION[key] === page);
  return name ? { name, sessionId } : null;
}
