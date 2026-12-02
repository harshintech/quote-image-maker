const axios = require("axios");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Flag to control Instagram publishing.
 * Currently disabled per project requirements (focusing on Facebook Page "Everytime Winning").
 * When ready to enable Instagram, set ENABLED = true and verify INSTAGRAM_BUSINESS_ID in .env.
 */
const INSTAGRAM_CONFIG = {
  ENABLED: false, // Set to true when ready to enable Instagram publishing
};

/**
 * Publishes a 9:16 Reel (or image) to Instagram Business account.
 * Preserved for future use (currently disabled via INSTAGRAM_CONFIG.ENABLED = false).
 */
async function postToInstagram(mediaUrl, caption, options = {}) {
  if (!INSTAGRAM_CONFIG.ENABLED) {
    console.log("ℹ️ Instagram publishing is currently disabled. Skipping Instagram Reel.");
    return { skipped: true, reason: "Instagram disabled per configuration" };
  }

  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
  const igId = process.env.INSTAGRAM_BUSINESS_ID;

  if (!token || !igId) {
    throw new Error("Instagram credentials missing in environment variables.");
  }

  const isVideo = options.isVideo !== undefined ? options.isVideo : /\.(mp4|mov|webm)(\?.*)?$/i.test(mediaUrl || "");

  try {
    const params = isVideo
      ? {
          media_type: "REELS",
          video_url: mediaUrl,
          caption,
          share_to_feed: true,
          access_token: token,
        }
      : {
          image_url: mediaUrl,
          caption,
          access_token: token,
        };

    const media = await axios.post(
      `https://graph.facebook.com/v23.0/${igId}/media`,
      null,
      { params }
    );

    const creationId = media.data.id;

    // Wait for Instagram container processing (longer for Reels)
    await sleep(isVideo ? 10000 : 5000);

    const publish = await axios.post(
      `https://graph.facebook.com/v23.0/${igId}/media_publish`,
      null,
      {
        params: {
          creation_id: creationId,
          access_token: token,
        },
      }
    );

    return publish.data;
  } catch (err) {
    const msg = err.response && err.response.data && err.response.data.error
      ? `Instagram API Error: ${err.response.data.error.message}`
      : err.message;
    console.error("Instagram Publishing Error:", msg);
    throw new Error(msg);
  }
}

module.exports = postToInstagram;
module.exports.INSTAGRAM_CONFIG = INSTAGRAM_CONFIG;
