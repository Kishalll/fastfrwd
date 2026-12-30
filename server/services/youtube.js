/**
 * YouTube Service — Uses yt-dlp for reliable transcript extraction
 * Reads playlists and single videos (no API key needed)
 * Uses yt-dlp (via youtube-dl-exec) for caption/subtitle extraction
 */

import youtubedl from 'youtube-dl-exec';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { parseYoutubeLink } from '../../src/youtubeLink.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const TEMP_DIR = join(__dirname, '..', 'data', 'temp');

// Ensure temp dir exists
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

// yt-dlp gives seconds, we want MM:SS or HH:MM:SS
function toDuration(seconds) {
  if (!seconds) return 'Unknown';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(Math.floor(seconds % 60)).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/**
 * The title and videos behind a link: every video of a playlist, or the one video.
 * A link with both counts as the playlist.
 */
export async function getVideos(link) {
  const { videoId, playlistId } = parseYoutubeLink(link) || {};
  if (playlistId) return getPlaylist(playlistId);
  if (videoId) return getVideo(videoId);
  throw new Error('This is not a YouTube video or playlist link');
}

async function getPlaylist(playlistId) {
  try {
    const result = await youtubedl(`https://www.youtube.com/playlist?list=${playlistId}`, {
      dumpSingleJson: true,
      flatPlaylist: true,
      noWarnings: true,
    });

    const videos = (result.entries || []).filter((entry) => entry.id).map((entry, i) => ({
      id: entry.id,
      title: entry.title || `Video ${i + 1}`,
      duration: toDuration(entry.duration),
    }));
    if (videos.length === 0) throw new Error('No videos found in this playlist. It may be private or empty.');

    return { title: result.title || 'Unknown Playlist', videos };
  } catch (err) {
    throw new Error(`Failed to fetch playlist data: ${err.message || 'Unknown error'}`);
  }
}

async function getVideo(videoId) {
  try {
    const { title, duration } = await youtubedl(`https://www.youtube.com/watch?v=${videoId}`, {
      dumpSingleJson: true,
      noPlaylist: true,
      noWarnings: true,
      ignoreNoFormatsError: true, // only the title and length matter here
    });
    // yt-dlp makes up this title for a video that is not there
    if (!title || title === `youtube video #${videoId}`) throw new Error('no such video');
    return { title, videos: [{ id: videoId, title, duration: toDuration(duration) }] };
  } catch (err) {
    console.warn(`Could not open video ${videoId}: ${err.message}`);
    throw new Error('This video could not be opened. It may be private, removed or blocked in your country.');
  }
}

/**
 * Fetch transcript for a single video using yt-dlp
 * Downloads subtitles only (no video), parses the VTT/SRT output
 */
export async function getVideoTranscript(videoId) {
  // Unique per call: a cancelled job may still be downloading this same video
  const prefix = `sub_${videoId}_${Date.now()}`;
  const outputBase = join(TEMP_DIR, prefix);

  // Helper: find and parse any subtitle files that were downloaded
  function tryReadSubFiles() {
    const files = fs.readdirSync(TEMP_DIR).filter(f => f.startsWith(prefix) && (f.endsWith('.vtt') || f.endsWith('.srt')));
    if (files.length === 0) return null;

    const subFile = join(TEMP_DIR, files[0]);
    const content = fs.readFileSync(subFile, 'utf-8');
    const result = parseSubtitleFile(content);

    // Clean up all temp files
    for (const f of files) {
      try { fs.unlinkSync(join(TEMP_DIR, f)); } catch (e) { /* ignore */ }
    }

    if (result.text.length === 0) return null;

    const langMatch = files[0].match(/\.([a-z]{2}(?:-[a-zA-Z]+)?)\.(vtt|srt)$/);
    const language = langMatch ? langMatch[1] : 'unknown';

    console.log(`  📝 Transcript extracted for ${videoId} (lang: ${language}, ${result.segments.length} segments)`);

    return {
      success: true,
      text: result.text,
      segments: result.segments,
      charCount: result.text.length,
      language,
    };
  }

  try {
    // Use yt-dlp to download subtitles only (English first to avoid rate limits)
    await youtubedl(`https://www.youtube.com/watch?v=${videoId}`, {
      writeAutoSub: true,
      writeSub: true,
      subLang: 'en',
      subFormat: 'vtt',
      skipDownload: true,
      output: outputBase + '.%(ext)s',
      noWarnings: true,
      noCallHome: true,
      noCheckCertificates: true,
    });
  } catch (err) {
    // yt-dlp may throw even on partial success (e.g., got English, failed on Tamil)
    // Check if subtitle files were created anyway
  }

  // Check for subtitle files (works whether yt-dlp succeeded or partially failed)
  const result = tryReadSubFiles();
  if (result) return result;

  return {
    success: false,
    text: '',
    error: 'This video has no captions, so there is nothing to read.',
  };
}

function cleanCaptionLine(line) {
  return line
    .replace(/<[^>]+>/g, '')       // strip HTML/VTT tags
    .replace(/\{[^}]+\}/g, '')     // strip SRT formatting
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

/**
 * Parse VTT or SRT subtitle content into text segments
 */
export function parseSubtitleFile(content) {
  const segments = [];
  let fullText = '';
  let lastLine = '';

  // Split into blocks
  const blocks = content.split(/\n\n+/);

  for (const block of blocks) {
    const lines = block.trim().split('\n');

    // Find timestamp line (00:00:01.234 --> 00:00:03.456)
    let timestampLine = null;
    let textLines = [];

    for (const line of lines) {
      if (line.includes('-->')) {
        timestampLine = line;
      } else if (timestampLine && line.trim() && !line.match(/^\d+$/) && !line.startsWith('WEBVTT') && !line.startsWith('Kind:') && !line.startsWith('Language:')) {
        textLines.push(line.trim());
      }
    }

    if (timestampLine && textLines.length > 0) {
      // Parse timestamp
      const timeMatch = timestampLine.match(/(\d{2}):(\d{2}):(\d{2})/);
      let timestamp = '0:00';
      if (timeMatch) {
        const h = parseInt(timeMatch[1]);
        const m = parseInt(timeMatch[2]);
        const s = parseInt(timeMatch[3]);
        timestamp = h > 0
          ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
          : `${m}:${String(s).padStart(2, '0')}`;
      }

      // Auto-captions scroll, so each line shows up again in the next cues
      const text = textLines
        .map(cleanCaptionLine)
        .filter((line) => {
          if (!line || line === lastLine) return false;
          lastLine = line;
          return true;
        })
        .join(' ');

      if (text) {
        segments.push({ timestamp, text });
        fullText += text + ' ';
      }
    }
  }

  return { text: fullText.trim(), segments };
}
