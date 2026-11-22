const axios = require("axios");

/**
 * Publishes an image with a caption to the Facebook Page "Everytime Winning".
 * Uses the Facebook Graph API /photos endpoint.
 *
 * @param {string} imageUrl - Public Cloudinary image URL
 * @param {string} caption - Post caption / quote text
 * @returns {Promise<{ success: boolean, id: string, post_id: string }>}
 */
async function postToFacebook(imageUrl, caption) {
  const pageId = process.env.FACEBOOK_PAGE_ID;
  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;

  if (!pageId || !token) {
    throw new Error("Facebook Page ID or Page Access Token is missing from environment variables.");
  }

  try {
    const response = await axios.post(
      `https://graph.facebook.com/v23.0/${pageId}/photos`,
      null,
      {
        params: {
          url: imageUrl,
          caption: caption,
          access_token: token,
        },
        timeout: 30000,
      }
    );

    return {
      success: true,
      id: response.data.id,
      post_id: response.data.post_id || response.data.id,
    };
  } catch (err) {
    let errorMessage = "Facebook publishing failed";

    if (err.response && err.response.data && err.response.data.error) {
      const fbError = err.response.data.error;
      errorMessage = `Facebook API Error [Code ${fbError.code}]: ${fbError.message}`;
      if (fbError.error_user_msg) {
        errorMessage += ` - ${fbError.error_user_msg}`;
      }
    } else if (err.message) {
      errorMessage = `Facebook request failed: ${err.message}`;
    }

    console.error("Facebook Publishing Error:", errorMessage);
    const customError = new Error(errorMessage);
    customError.fbDetails = err.response ? err.response.data : null;
    throw customError;
  }
}

module.exports = postToFacebook;
