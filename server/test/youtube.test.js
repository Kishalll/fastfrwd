import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubtitleFile } from '../services/youtube.js';
import { parseYoutubeLink } from '../../src/youtubeLink.js';

test('videos and playlists are recognised in every kind of YouTube link', () => {
  const id = 'dQw4w9WgXcQ';
  const video = { videoId: id, playlistId: null };
  for (const link of [
    `https://www.youtube.com/watch?v=${id}`, `youtube.com/watch?v=${id}&t=42s`, `https://m.youtube.com/watch?app=desktop&v=${id}`,
    `https://youtu.be/${id}?si=abc`, `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/live/${id}?feature=share`,
    `https://www.youtube.com/embed/${id}`, ` https://music.youtube.com/watch?v=${id} `,
  ]) assert.deepEqual(parseYoutubeLink(link), video, link);

  assert.deepEqual(parseYoutubeLink('https://www.youtube.com/playlist?list=PLabc_-1'), { videoId: null, playlistId: 'PLabc_-1' });
  assert.deepEqual(parseYoutubeLink(`https://www.youtube.com/watch?v=${id}&list=PLabc&index=3`), { videoId: id, playlistId: 'PLabc' });
  // Endless mixes, Watch later and Liked videos cannot be listed
  for (const list of ['RDdQw4w9WgXcQ', 'WL', 'LL']) assert.deepEqual(parseYoutubeLink(`https://www.youtube.com/watch?v=${id}&list=${list}`), video, list);
});

test('other links are refused', () => {
  for (const link of ['', 'hello', 'https://example.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/', 'https://www.youtube.com/@someone', 'https://youtu.be/short', 'https://www.youtube.com/watch?v=--bad id--']) {
    assert.equal(parseYoutubeLink(link), null, link);
  }
});

// Same shape YouTube sends: each line scrolls through three cues
const ROLLING = `WEBVTT
Kind: captions
Language: en

00:00:04.280 --> 00:00:06.830 align:start position:0%
 
This<00:00:04.760><c> is</c><00:00:04.960><c> a</c><00:00:05.000><c> three.</c>

00:00:06.830 --> 00:00:06.840 align:start position:0%
This is a three.
 

00:00:06.840 --> 00:00:08.350 align:start position:0%
This is a three.
It's<00:00:07.040><c> sloppily</c><00:00:07.360><c> written</c>

00:00:08.350 --> 00:00:08.360 align:start position:0%
It's sloppily written
 
`;

test('scrolling auto-captions are read once', () => {
  const { text, segments } = parseSubtitleFile(ROLLING);
  assert.equal(text, "This is a three. It's sloppily written");
  assert.deepEqual(segments, [
    { timestamp: '0:04', text: 'This is a three.' },
    { timestamp: '0:06', text: "It's sloppily written" },
  ]);
});

test('a line the teacher says again later is kept', () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
Check the pointer

00:00:03.000 --> 00:00:04.000
Run it

00:00:05.000 --> 00:00:06.000
Check the pointer
`;
  assert.equal(parseSubtitleFile(vtt).text, 'Check the pointer Run it Check the pointer');
});

test('normal multi-line captions stay intact', () => {
  const vtt = `WEBVTT

00:00:01.000 --> 00:00:02.000
Tom &amp; Jerry
<i>share</i> a pointer
`;
  assert.equal(parseSubtitleFile(vtt).text, 'Tom & Jerry share a pointer');
});
