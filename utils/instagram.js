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
 * Publishes an image to Instagram Business account.
 * Preserved for future use.
 */
async function postToInstagram(imageUrl, caption) {
  if (!INSTAGRAM_CONFIG.ENABLED) {
    console.log("ℹ️ Instagram publishing is currently disabled. Skipping Instagram post.");
    return { skipped: true, reason: "Instagram disabled per configuration" };
  }

  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
  const igId = process.env.INSTAGRAM_BUSINESS_ID;

  if (!token || !igId) {
    throw new Error("Instagram credentials missing in environment variables.");
  }

  try {
    const media = await axios.post(
      `https://graph.facebook.com/v23.0/${igId}/media`,
      null,
      {
        params: {
          image_url: imageUrl,
          caption,
          access_token: token,
        },
      }
    );

    const creationId = media.data.id;

    // Wait for Instagram to finish container processing
    await sleep(5000);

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
