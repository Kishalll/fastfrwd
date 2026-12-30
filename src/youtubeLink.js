// Used by the page and the server

const HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];
// Endless mixes and private lists like Watch later, YouTube does not hand these out
const UNLISTED = /^(RD|WL$|LL$|LM$)/;

/**
 * The video and playlist in a YouTube link, or null when it has neither.
 * A video opened from a playlist has both.
 */
export function parseYoutubeLink(input) {
  let url;
  try {
    const text = input.trim();
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!HOSTS.includes(url.hostname)) return null;

  const [, first, second] = url.pathname.split('/');
  const id = url.hostname === 'youtu.be' ? first
    : ['shorts', 'live', 'embed'].includes(first) ? second
    : url.searchParams.get('v');
  const list = url.searchParams.get('list') || '';

  const videoId = /^[\w-]{11}$/.test(id || '') ? id : null;
  const playlistId = /^[\w-]+$/.test(list) && !UNLISTED.test(list) ? list : null;
  return videoId || playlistId ? { videoId, playlistId } : null;
}
