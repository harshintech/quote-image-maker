const fs = require("fs");
const axios = require("axios");

/**
 * Formats Facebook Graph API errors clearly.
 */
function formatFacebookError(err, fallbackMsg = "Facebook Reel publishing failed") {
  let errorMessage = fallbackMsg;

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
  return customError;
}

/**
 * Publishes a 9:16 vertical MP4 Reel to the Facebook Page "Everytime Winning".
 * Uses the official 3-step Facebook Graph API /{page-id}/video_reels endpoint:
 *   1. upload_phase=start -> obtain video_id and upload_url
 *   2. Upload binary MP4 bytes (or file_url) to rupload.facebook.com
 *   3. upload_phase=finish with video_state=PUBLISHED
 *
 * @param {string} videoSource - Local path to .mp4 Reel file (or public HTTPS URL fallback)
 * @param {string} caption - Reel description / quote caption
 * @returns {Promise<{ success: boolean, id: string, post_id: string, mediaType: string }>}
 */
async function postReelToFacebook(videoSource, caption) {
  const pageId = process.env.FACEBOOK_PAGE_ID;
  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;

  if (!pageId || !token) {
    throw new Error("Facebook Page ID or Page Access Token is missing from environment variables.");
  }

  if (!videoSource) {
    throw new Error("Video source is required to upload a Facebook Reel.");
  }

  const baseReelsEndpoint = `https://graph.facebook.com/v23.0/${pageId}/video_reels`;

  try {
    // Step 1: Initialize Reels upload session
    console.log("[Facebook Reels] Step 1/3: Initializing upload session (upload_phase=start)...");
    const startRes = await axios.post(baseReelsEndpoint, null, {
      params: {
        upload_phase: "start",
        access_token: token,
      },
      timeout: 30000,
    });

    const { video_id: videoId, upload_url: uploadUrl } = startRes.data || {};
    if (!videoId || !uploadUrl) {
      throw new Error("Facebook Reels start phase did not return video_id or upload_url.");
    }
    console.log(`[Facebook Reels] Session initialized. Video ID: ${videoId}`);

    // Step 2: Upload MP4 video to rupload.facebook.com
    console.log("[Facebook Reels] Step 2/3: Uploading 9:16 MP4 Reel video...");
    const isRemoteUrl = /^https?:\/\//i.test(videoSource);

    if (isRemoteUrl) {
      await axios.post(uploadUrl, null, {
        headers: {
          Authorization: `OAuth ${token}`,
          file_url: videoSource,
        },
        timeout: 60000,
      });
    } else {
      if (!fs.existsSync(videoSource)) {
        throw new Error(`Local Reel video file not found: ${videoSource}`);
      }
      const videoBuffer = fs.readFileSync(videoSource);
      const fileSize = videoBuffer.length;

      await axios.post(uploadUrl, videoBuffer, {
        headers: {
          Authorization: `OAuth ${token}`,
          offset: "0",
          file_size: String(fileSize),
          "Content-Type": "application/octet-stream",
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        timeout: 90000,
      });
    }
    console.log("[Facebook Reels] Video binary upload complete.");

    // Step 3: Finish upload session and publish Reel
    console.log("[Facebook Reels] Step 3/3: Publishing Reel (upload_phase=finish)...");
    const finishRes = await axios.post(baseReelsEndpoint, null, {
      params: {
        upload_phase: "finish",
        video_id: videoId,
        video_state: "PUBLISHED",
        description: caption || "",
        access_token: token,
      },
      timeout: 30000,
    });

    if (!finishRes.data || finishRes.data.success === false) {
      throw new Error(`Facebook Reels finish phase failed: ${JSON.stringify(finishRes.data)}`);
    }

    // Brief status check (poll up to 3 times) to catch immediate Meta processing errors
    let processingStatus = "processing";
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const statusRes = await axios.get(`https://graph.facebook.com/v23.0/${videoId}`, {
          params: { fields: "status", access_token: token },
          timeout: 15000,
        });
        const st = statusRes.data && statusRes.data.status ? statusRes.data.status : null;
        if (st) {
          processingStatus = st.video_status || "unknown";
          const pubErr = st.publishing_phase && st.publishing_phase.error;
          const procErr = st.processing_phase && st.processing_phase.error;
          const upErr = st.uploading_phase && st.uploading_phase.error;
          const phaseError = pubErr || procErr || upErr;
          if (phaseError) {
            throw new Error(`Facebook Reel processing error: ${phaseError.message || JSON.stringify(phaseError)}`);
          }
          if (processingStatus === "ready" || (st.publishing_phase && st.publishing_phase.status === "complete")) {
            break;
          }
        }
      } catch (pollErr) {
        if (pollErr.message && pollErr.message.startsWith("Facebook Reel processing error")) {
          throw pollErr;
        }
        // Ignore transient status-check errors if finish succeeded
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }

    console.log(`[Facebook Reels] ✅ Reel published successfully! Reel Video ID: ${videoId} (status: ${processingStatus})`);

    return {
      success: true,
      id: videoId,
      post_id: videoId,
      mediaType: "reel",
      processingStatus,
    };
  } catch (err) {
    throw formatFacebookError(err, "Facebook Reel publishing failed");
  }
}

module.exports = postReelToFacebook;
module.exports.postReelToFacebook = postReelToFacebook;
