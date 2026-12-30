// Stands in for services/youtube.js, so tests never touch YouTube
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// The link 'video z' is the single video z, everything else a playlist of three
export async function getVideos(url) {
  await wait(150);
  if (url.startsWith('video ')) return { title: `Lecture ${url.slice(6)}`, videos: [{ id: url.slice(6), title: url.slice(6), duration: '2:00' }] };
  return { title: 'Test', videos: ['a', 'b', 'c'].map((id) => ({ id, title: id, duration: '1:00' })) };
}

export async function getVideoTranscript(id) {
  await wait(150);
  return { success: true, text: `transcript of ${id}`, charCount: 15 };
}
