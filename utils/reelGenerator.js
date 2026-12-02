const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { generateQuoteImage } = require("./imageGenerator");

let ffmpegBinary = "ffmpeg";
try {
  const staticPath = require("ffmpeg-static");
  if (staticPath && fs.existsSync(staticPath)) {
    ffmpegBinary = staticPath;
  }
} catch (_) {}

const REEL_DURATION_SECONDS = 5;
const REEL_WIDTH = 1080;
const REEL_HEIGHT = 1920;

const reelsDir = path.join(__dirname, "..", "reels");
if (!fs.existsSync(reelsDir)) {
  fs.mkdirSync(reelsDir, { recursive: true });
}

/**
 * Generates a 5-second silent (no song) 9:16 (1080x1920) MP4 Reel from a quote and optional author.
 * Includes a blank silent stereo AAC-LC 48kHz audio track so Facebook Graph API /video_reels
 * processes the container cleanly without failing on missing audio stream.
 *
 * @param {object} params
 * @param {string} params.quoteText - Quote string
 * @param {string|null} [params.author] - Optional author attribution
 * @param {string} [params.id] - Unique job identifier for temp filenames
 * @returns {Promise<{ imagePath: string, videoPath: string, duration: number, width: number, height: number }>}
 */
async function generateQuoteReel({ quoteText, author = null, id = null }) {
  const uniqueId = id || `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const imagePath = path.join(reelsDir, `frame_${uniqueId}.png`);
  const videoPath = path.join(reelsDir, `reel_${uniqueId}.mp4`);

  // Step 1: Render 9:16 centered PNG frame
  await generateQuoteImage(quoteText, imagePath, author);

  // Step 2: Encode 5-second 9:16 H.264 MP4 with 0.5s fade-in and silent AAC-LC audio stream (no song)
  const ffmpegArgs = [
    "-y",
    "-loop", "1",
    "-t", String(REEL_DURATION_SECONDS),
    "-i", imagePath,
    "-f", "lavfi",
    "-t", String(REEL_DURATION_SECONDS),
    "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    "-vf", "fade=t=in:st=0:d=0.5",
    "-c:v", "libx264",
    "-tune", "stillimage",
    "-preset", "veryfast",
    "-crf", "23",
    "-threads", "2",
    "-pix_fmt", "yuv420p",
    "-r", "30",
    "-g", "60",
    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "48000",
    "-ac", "2",
    "-shortest",
    "-max_muxing_queue_size", "1024",
    "-movflags", "+faststart",
    videoPath,
  ];

  await new Promise((resolve, reject) => {
    execFile(ffmpegBinary, ffmpegArgs, { maxBuffer: 10 * 1024 * 1024, timeout: 45000 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(`FFmpeg Reel encoding failed (${ffmpegBinary}): ${stderr || err.message}`));
      }
      resolve();
    });
  });

  if (!fs.existsSync(videoPath) || fs.statSync(videoPath).size === 0) {
    throw new Error("Generated Reel MP4 file is missing or empty.");
  }

  return {
    imagePath,
    videoPath,
    duration: REEL_DURATION_SECONDS,
    width: REEL_WIDTH,
    height: REEL_HEIGHT,
  };
}

module.exports = {
  generateQuoteReel,
  REEL_DURATION_SECONDS,
  REEL_WIDTH,
  REEL_HEIGHT,
};
