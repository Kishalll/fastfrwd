// Stands in for services/youtube.js, so tests never touch YouTube
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function getPlaylistVideos() {
  await wait(150);
  return { title: 'Test', videos: ['a', 'b', 'c'].map((id) => ({ id, title: id, duration: '1:00' })) };
}

export async function getVideoTranscript(id) {
  await wait(150);
  return { success: true, text: `transcript of ${id}`, charCount: 15 };
}
