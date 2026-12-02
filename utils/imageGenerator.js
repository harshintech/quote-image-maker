const fs = require("fs");
const path = require("path");
const { createCanvas, loadImage, registerFont } = require("canvas");

// =======================
// Register Fonts Once
// =======================
const loraFontPath = path.join(__dirname, "..", "fonts", "Lora-Regular.ttf");
const poppinsFontPath = path.join(__dirname, "..", "fonts", "Poppins-Regular.ttf");

if (fs.existsSync(loraFontPath)) {
  registerFont(loraFontPath, { family: "Lora" });
}
if (fs.existsSync(poppinsFontPath)) {
  registerFont(poppinsFontPath, { family: "Poppins" });
}

// Ensure output folder exists
const reelsDir = path.join(__dirname, "..", "reels");
if (!fs.existsSync(reelsDir)) {
  fs.mkdirSync(reelsDir, { recursive: true });
}

/**
 * Calculates optimal typography settings for 9:16 vertical Reel (1080x1920)
 */
function getTypography(quote) {
  const wordCount = quote.trim().split(/\s+/).length;
  const charCount = quote.trim().length;

  if (charCount > 300 || wordCount > 55) {
    return { fontSize: 36, lineHeight: 56, maxWidth: 840 };
  } else if (charCount > 180 || wordCount > 35) {
    return { fontSize: 40, lineHeight: 62, maxWidth: 840 };
  } else if (charCount > 100 || wordCount > 20) {
    return { fontSize: 44, lineHeight: 68, maxWidth: 820 };
  } else {
    // Short sharp quote
    return { fontSize: 48, lineHeight: 74, maxWidth: 800 };
  }
}

/**
 * Wraps text into lines based on canvas measureText and maxWidth
 */
function wrapLines(ctx, text, maxWidth) {
  const paragraphs = text.split("\n").filter((p) => p.trim().length > 0);
  const allLines = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const words = paragraphs[pIdx].trim().split(/\s+/);
    let currentLine = "";

    for (const word of words) {
      const testLine = currentLine ? currentLine + " " + word : word;
      const width = ctx.measureText(testLine).width;

      if (width > maxWidth) {
        if (currentLine) allLines.push(currentLine);
        currentLine = word;
      } else {
        currentLine = testLine;
      }
    }

    if (currentLine) {
      allLines.push(currentLine);
    }

    if (pIdx < paragraphs.length - 1) {
      allLines.push("");
    }
  }

  return allLines;
}

/**
 * Generates a 9:16 (1080x1920) pure-black quote frame with horizontally and vertically centered quote text.
 *
 * @param {string} quote - Quote string to render
 * @param {string} [outputPath] - Optional file path to save PNG image to
 * @param {string|null} [author] - Optional author attribution
 * @returns {Promise<{ filePath: string, buffer: Buffer, width: number, height: number }>}
 */
async function generateQuoteImage(quote, outputPath, author = null) {
  const WIDTH = 1080;
  const HEIGHT = 1920;

  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");

  // Solid pure black background (#000000) for clean 9:16 Reel frame
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Subtle background draw if black.jpg exists (stretched safely to 1080x1920)
  const bgPath = path.join(__dirname, "..", "black.jpg");
  if (fs.existsSync(bgPath)) {
    try {
      const background = await loadImage(bgPath);
      ctx.drawImage(background, 0, 0, WIDTH, HEIGHT);
    } catch (_) { }
  }

  // Typography selection
  const typo = getTypography(quote);
  let fontSize = typo.fontSize;
  let lineHeight = typo.lineHeight;
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `${fontSize}px Lora`;

  const hasAuthor = Boolean(author && author.trim());
  const authorExtra = hasAuthor ? 85 : 0;

  // Wrap lines within safe horizontal width (leaves 120px margin each side for Reels UI)
  let lines = wrapLines(ctx, quote, typo.maxWidth);
  let totalHeight = lines.length * lineHeight + authorExtra;

  // Keep content safely inside vertical Reel center safe zone (max ~1120px tall)
  const MAX_CONTENT_HEIGHT = 1120;
  if (totalHeight > MAX_CONTENT_HEIGHT) {
    fontSize = Math.max(28, Math.floor(fontSize * (MAX_CONTENT_HEIGHT / totalHeight)));
    lineHeight = Math.floor(fontSize * 1.52);
    ctx.font = `${fontSize}px Lora`;
    lines = wrapLines(ctx, quote, typo.maxWidth);
    totalHeight = lines.length * lineHeight + authorExtra;
  }

  const effectiveLineHeight = Math.min(lineHeight, Math.floor((MAX_CONTENT_HEIGHT - authorExtra) / Math.max(lines.length, 1)));
  const blockHeight = lines.length * effectiveLineHeight + authorExtra;

  // Center horizontally and vertically in the 1080x1920 Reel frame
  ctx.textAlign = "center";
  ctx.textBaseline = "top";

  const centerX = WIDTH / 2;
  let y = Math.max(260, Math.floor((HEIGHT - blockHeight) / 2) - 20);

  for (const line of lines) {
    if (line) {
      ctx.fillText(line, centerX, y);
    }
    y += effectiveLineHeight;
  }

  // Draw centered Author attribution if present
  if (hasAuthor) {
    y += Math.max(32, Math.floor(effectiveLineHeight * 0.65));
    ctx.save();
    ctx.textAlign = "center";
    ctx.fillStyle = "#E4E4E7";
    ctx.font = "italic 34px Lora";
    ctx.fillText(`— ${author.trim()}`, centerX, y);
    ctx.restore();
  }

  // =======================
  // Watermark Footer: Everytimewinning (inside Reels bottom safe zone)
  // =======================
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.globalAlpha = 0.48;
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "28px Poppins";
  ctx.fillText("Everytimewinning", WIDTH / 2, HEIGHT - 210);
  ctx.restore();

  const buffer = canvas.toBuffer("image/png");

  const finalPath = outputPath || path.join(reelsDir, `quote_${Date.now()}.png`);
  fs.writeFileSync(finalPath, buffer);

  return { filePath: finalPath, buffer, width: WIDTH, height: HEIGHT };
}

module.exports = {
  generateQuoteImage,
  getTypography,
};
