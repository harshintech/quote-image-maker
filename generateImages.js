const fs = require("fs");
const path = require("path");
const { generateQuoteImage } = require("./utils/imageGenerator");

async function main() {
  const quotesFile = path.join(__dirname, "quotes.json");

  if (!fs.existsSync(quotesFile)) {
    console.error("quotes.json not found.");
    process.exit(1);
  }

  const quotes = JSON.parse(fs.readFileSync(quotesFile, "utf8"));
  if (!quotes || !quotes.length) {
    console.log("No quotes found in quotes.json.");
    process.exit(1);
  }

  const quote = quotes[0];
  const targetPath = path.join(__dirname, "reels", "reel.png");

  const result = await generateQuoteImage(quote, targetPath);
  console.log("✅ reel.png generated successfully at:", result.filePath);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Image generation error:", err);
    process.exit(1);
  });
}

module.exports = { generateQuoteImage };
