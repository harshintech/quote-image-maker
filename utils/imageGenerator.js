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
 * Calculates optimal typography settings based on quote length
 */
function getTypography(quote) {
  const wordCount = quote.trim().split(/\s+/).length;
  const charCount = quote.trim().length;

  if (charCount > 300 || wordCount > 55) {
    return { fontSize: 32, lineHeight: 50, maxWidth: 840 };
  } else if (charCount > 180 || wordCount > 35) {
    return { fontSize: 36, lineHeight: 56, maxWidth: 840 };
  } else if (charCount > 100 || wordCount > 20) {
    return { fontSize: 40, lineHeight: 60, maxWidth: 820 };
  } else {
    // Short sharp quote
    return { fontSize: 44, lineHeight: 66, maxWidth: 800 };
  }
}

/**
 * Wraps text into lines based on canvas measureText and maxWidth
 */
function wrapLines(ctx, text, maxWidth) {
  // Preserve intentional paragraphs if any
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

    // Add empty line spacing between distinct paragraphs
    if (pIdx < paragraphs.length - 1) {
      allLines.push("");
    }
  }

  return allLines;
}

/**
 * Generates an image for the quote and saves it to outputPath (or returns buffer).
 * Matches the exact aesthetic, centering, and branding established in generateImages.js.
 *
 * @param {string} quote - Quote string to render
 * @param {string} [outputPath] - Optional file path to save image to
 * @returns {Promise<{ filePath: string, buffer: Buffer }>}
 */
async function generateQuoteImage(quote, outputPath, author = null) {
  const WIDTH = 1080;
  const HEIGHT = 1350;

  const bgPath = path.join(__dirname, "..", "black.jpg");
  const background = await loadImage(bgPath);

  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");

  // Draw background
  ctx.drawImage(background, 0, 0, WIDTH, HEIGHT);

  // Typography selection
  const typo = getTypography(quote);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `${typo.fontSize}px Lora`;

  const authorExtra = (author && author.trim()) ? 70 : 0;

  // Wrap lines
  let lines = wrapLines(ctx, quote, typo.maxWidth);
  let totalHeight = lines.length * typo.lineHeight + authorExtra;

  // If text is still too tall (> 900px), scale down typography dynamically
  if (totalHeight > 900) {
    const scaledFontSize = Math.max(26, Math.floor(typo.fontSize * (900 / totalHeight)));
    const scaledLineHeight = Math.floor(scaledFontSize * 1.5);
    ctx.font = `${scaledFontSize}px Lora`;
    lines = wrapLines(ctx, quote, typo.maxWidth);
    totalHeight = lines.length * scaledLineHeight + authorExtra;
  }

  const effectiveLineHeight = Math.min(typo.lineHeight, Math.floor((950 - authorExtra) / Math.max(lines.length, 1)));

  // Calculate paragraph horizontal centering
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  let widestLine = 0;
  for (const line of lines) {
    if (line) {
      const width = ctx.measureText(line).width;
      widestLine = Math.max(widestLine, width);
    }
  }

  const paragraphX = Math.max(80, (WIDTH - widestLine) / 2);
  let y = Math.max(120, (HEIGHT - (lines.length * effectiveLineHeight + authorExtra)) / 2);

  // Draw lines
  for (const line of lines) {
    if (line) {
      ctx.fillText(line, paragraphX, y);
    }
    y += effectiveLineHeight;
  }

  // Draw Author attribution if present (for research quotes)
  if (author && author.trim()) {
    y += Math.max(28, Math.floor(effectiveLineHeight * 0.7));
    ctx.save();
    ctx.fillStyle = "#E4E4E7";
    ctx.font = "italic 32px Lora";
    ctx.fillText(`— ${author.trim()}`, paragraphX, y);
    ctx.restore();
  }

  // =======================
  // Watermark Footer: Everytimewinning
  // =======================
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.globalAlpha = 0.45;
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "28px Poppins";
  ctx.fillText("Everytimewinning", WIDTH / 2, HEIGHT - 60);
  ctx.restore();

  const buffer = canvas.toBuffer("image/png");

  const finalPath = outputPath || path.join(reelsDir, `quote_${Date.now()}.png`);
  fs.writeFileSync(finalPath, buffer);

  return { filePath: finalPath, buffer };
}

module.exports = {
  generateQuoteImage,
  getTypography,
};
