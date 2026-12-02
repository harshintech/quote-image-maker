/**
 * Everytime Winning - Frontend Application Logic
 * Mobile-First Responsive Client
 */

// State
let currentFilterStatus = "all";
let isSubmitting = false;

/**
 * Helper for mutating POST requests supporting optional DASHBOARD_PIN when set on server.
 */
async function protectedPost(url, bodyObj = null) {
  const buildHeaders = () => {
    const h = { "Content-Type": "application/json" };
    const savedPin = sessionStorage.getItem("ew_dashboard_pin");
    if (savedPin) h["x-dashboard-pin"] = savedPin;
    return h;
  };

  let res = await fetch(url, {
    method: "POST",
    headers: buildHeaders(),
    body: bodyObj !== null ? JSON.stringify(bodyObj) : undefined,
  });

  if (res.status === 401) {
    const enteredPin = window.prompt("Enter Dashboard PIN to authorize action:");
    if (!enteredPin) {
      return res;
    }
    sessionStorage.setItem("ew_dashboard_pin", enteredPin.trim());
    res = await fetch(url, {
      method: "POST",
      headers: buildHeaders(),
      body: bodyObj !== null ? JSON.stringify(bodyObj) : undefined,
    });
  }

  return res;
}

/**
 * Safely parses JSON from fetch Response even if Render returns an empty body or HTML 502/504 page.
 */
async function safeReadJson(res) {
  const rawText = await res.text();
  if (!rawText || !rawText.trim()) {
    throw new Error(`Server returned an empty response (HTTP ${res.status}). It may be waking up or timed out — please check Post History.`);
  }
  try {
    return JSON.parse(rawText);
  } catch (_) {
    throw new Error(`Server returned invalid response (HTTP ${res.status}). Check Render logs or Post History.`);
  }
}

/**
 * Polls an async publishing job (/api/jobs/:jobId) until completed or failed.
 */
async function pollPublishJob(jobId, onStage = null) {
  const maxPolls = 120; // up to 3 minutes
  for (let i = 0; i < maxPolls; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const pollRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
    const pollData = await safeReadJson(pollRes);

    if (!pollRes.ok || !pollData.success) {
      throw new Error(pollData.error || "Lost connection to publishing job.");
    }

    const job = pollData.job;
    if (onStage && job.stage) {
      onStage(job.stage);
    }

    if (job.status === "completed") {
      return job.post;
    }
    if (job.status === "failed") {
      throw new Error(job.error || "Publishing failed.");
    }
  }
  throw new Error("Publishing is still taking longer than expected. Please refresh Post History in a moment.");
}

// ==========================================================================
// Initialization
// ==========================================================================
document.addEventListener("DOMContentLoaded", () => {
  startISTClock();
  checkFacebookConnection();
  loadSchedulerStatus();
  loadPosts();

  // Refresh scheduler & posts periodically (every 15s)
  setInterval(() => {
    loadSchedulerStatus(true);
  }, 15000);
});

// ==========================================================================
// Live IST Clock (Asia/Kolkata)
// ==========================================================================
function startISTClock() {
  function update() {
    try {
      const now = new Date();
      const istTime = now.toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour12: true,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const el = document.getElementById("istClock");
      if (el) el.innerText = `${istTime} IST`;
    } catch (_) { }
  }
  update();
  setInterval(update, 1000);
}

// ==========================================================================
// Facebook Connection Status
// ==========================================================================
async function checkFacebookConnection() {
  const dot = document.getElementById("fbStatusDot");
  const text = document.getElementById("fbStatusText");

  try {
    const res = await fetch("/api/status/facebook");
    const data = await safeReadJson(res);

    if (data.success && data.connected) {
      dot.className = "status-indicator live";
      text.innerText = `Connected (${data.page.name || "Everytime Winning"})`;
    } else {
      dot.className = "status-indicator error";
      text.innerText = "Facebook Disconnected";
    }
  } catch (err) {
    dot.className = "status-indicator error";
    text.innerText = "Connection Check Failed";
  }
}

// ==========================================================================
// Scheduler Dashboard
// ==========================================================================
async function loadSchedulerStatus(silent = false) {
  try {
    const res = await fetch("/api/scheduler");
    const json = await safeReadJson(res);

    if (!json.success || !json.data) return;

    const data = json.data;

    // Toggle button and checkbox
    const toggleBtn = document.getElementById("schedulerToggleBtn");
    const toggleText = document.getElementById("schedulerPillText");
    const checkbox = document.getElementById("schedulerCheckbox");
    const activeText = document.getElementById("statSchedulerActiveText");

    if (data.isActive) {
      toggleBtn.className = "scheduler-pill active";
      toggleText.innerText = "Scheduler Active";
      if (checkbox) checkbox.checked = true;
      if (activeText) {
        activeText.innerText = "Active";
        activeText.style.color = "var(--accent-green)";
      }
    } else {
      toggleBtn.className = "scheduler-pill paused";
      toggleText.innerText = "Scheduler Paused";
      if (checkbox) checkbox.checked = false;
      if (activeText) {
        activeText.innerText = "Paused";
        activeText.style.color = "var(--accent-amber)";
      }
    }

    // Metrics
    document.getElementById("statTodayPublished").innerText = data.todayPublishedCount;
    const totalSlots = data.totalDailySlots || 13;
    const totalEl = document.getElementById("statTotalSlots");
    if (totalEl) totalEl.innerText = ` / ${totalSlots}`;
    document.getElementById("statRemainingSlots").innerText = `${data.remainingCount} slots remaining`;

    const progressPct = Math.round((data.todayPublishedCount / totalSlots) * 100);
    document.getElementById("todayProgressBar").style.width = `${progressPct}%`;

    // Next Slot
    if (data.nextSlot) {
      document.getElementById("statNextSlotTime").innerText = data.nextSlot.label;
      if (data.nextSlot.minutesRemaining > 0) {
        const hrs = Math.floor(data.nextSlot.minutesRemaining / 60);
        const mins = data.nextSlot.minutesRemaining % 60;
        const countdownStr = hrs > 0 ? `in ${hrs}h ${mins}m` : `in ${mins} minutes`;
        document.getElementById("statNextSlotCountdown").innerText = countdownStr;
      } else {
        document.getElementById("statNextSlotCountdown").innerText = "Due now";
      }
    }

    // Slots Grid
    renderSlotsGrid(data.todaySchedule);

    // Last Run Summaries
    const successCard = document.getElementById("lastSuccessSummary");
    if (data.lastSuccessfulPost) {
      const p = data.lastSuccessfulPost;
      const timeStr = p.publishedAt
        ? new Date(p.publishedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true })
        : "";
      successCard.innerHTML = `<strong>${timeStr} IST:</strong> "${escapeHtml(p.quoteText)}"`;
    } else {
      successCard.innerText = "None recorded yet today";
    }

    const failCard = document.getElementById("lastFailSummary");
    if (data.lastFailedPost) {
      const p = data.lastFailedPost;
      failCard.innerHTML = `<span style="color:#f87171;">${escapeHtml(p.errorMessage || "Unknown error")}</span>`;
    } else {
      failCard.innerText = "None — system running smoothly";
    }
  } catch (err) {
    if (!silent) console.error("Error loading scheduler status:", err);
  }
}

function renderSlotsGrid(schedule) {
  const container = document.getElementById("slotsGrid");
  if (!container || !schedule) return;

  container.innerHTML = schedule
    .map((slot) => {
      let badgeClass = "badge-scheduled";
      let statusLabel = "Scheduled";

      if (slot.status === "published") {
        badgeClass = "badge-published";
        statusLabel = "Published";
      } else if (slot.status === "processing") {
        badgeClass = "badge-processing";
        statusLabel = "Publishing ⏳";
      } else if (slot.status === "failed") {
        badgeClass = "badge-failed";
        statusLabel = "Failed ⚠️";
      } else if (slot.status === "missed") {
        badgeClass = "badge-missed";
        statusLabel = "Past Window";
      }

      return `
        <div class="slot-card status-${slot.status}">
          <span class="slot-time">${slot.label}</span>
          <span class="slot-badge ${badgeClass}">${statusLabel}</span>
        </div>
      `;
    })
    .join("");
}

async function toggleScheduler(forcedState) {
  try {
    const payload = {};
    if (typeof forcedState === "boolean") {
      payload.active = forcedState;
    }

    const res = await protectedPost("/api/scheduler/toggle", payload);
    const data = await safeReadJson(res);

    if (data.success) {
      showToast(
        data.isActive ? "Scheduler Activated ✅" : "Scheduler Paused ⏸️",
        "info"
      );
      loadSchedulerStatus();
    }
  } catch (err) {
    showToast("Failed to toggle scheduler.", "error");
  }
}

// ==========================================================================
// Button A: Publish My Quote
// ==========================================================================
function updateUserQuoteCount() {
  const text = document.getElementById("userQuoteInput").value;
  document.getElementById("userQuoteCount").innerText = text.length;
}

async function previewOwnQuoteFrame() {
  const input = document.getElementById("userQuoteInput");
  const quote = input.value.trim();

  if (!quote) {
    showToast("Please enter a quote first to preview the 9:16 layout.", "error");
    input.focus();
    return;
  }

  const previewBtn = document.getElementById("btnPreviewOwn");
  const origLabel = previewBtn ? previewBtn.innerText : "";
  if (previewBtn) {
    previewBtn.disabled = true;
    previewBtn.innerText = "Rendering Preview...";
  }

  try {
    const res = await protectedPost("/api/preview-frame", { quote });
    const data = await safeReadJson(res);

    if (!res.ok || !data.success) {
      throw new Error(data.error || "Failed to generate preview.");
    }
    openImageModal(data.dataUrl, quote, "");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    if (previewBtn) {
      previewBtn.disabled = false;
      previewBtn.innerText = origLabel || "Preview 9:16 Frame";
    }
  }
}

async function publishOwnQuote() {
  if (isSubmitting) return;

  const input = document.getElementById("userQuoteInput");
  const quote = input.value.trim();

  if (!quote) {
    showToast("Please enter a quote before publishing.", "error");
    input.focus();
    return;
  }

  const btn = document.getElementById("btnPublishOwn");
  const originalText = btn.innerHTML;

  isSubmitting = true;
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner-small"></span> Creating 9:16 Reel & Uploading...`;

  try {
    const res = await protectedPost("/api/publish/user-quote", { quote });
    const data = await safeReadJson(res);

    if (!res.ok || !data.success) {
      throw new Error(data.error || "Failed to publish Reel.");
    }

    if (data.async && data.jobId) {
      await pollPublishJob(data.jobId, (stage) => {
        btn.innerHTML = `<span class="spinner-small"></span> ${escapeHtml(stage)}`;
      });
    }

    showToast("5s 9:16 Reel uploaded to Facebook successfully! 🎉", "success");
    input.value = "";
    updateUserQuoteCount();

    // Reload history & scheduler
    loadPosts();
    loadSchedulerStatus();
  } catch (err) {
    showToast(err.message, "error", 6000);
  } finally {
    isSubmitting = false;
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

// ==========================================================================
// Button B: Generate & Publish Quote
// ==========================================================================
async function generateAndPublishAIQuote() {
  if (isSubmitting) return;

  const btn = document.getElementById("btnGeneratePublish");
  const themeSelect = document.getElementById("themeSelect");
  const selectedTheme = themeSelect.value;
  const progressBox = document.getElementById("aiProgressInfo");
  const progressText = document.getElementById("aiProgressText");

  const originalText = btn.innerHTML;

  isSubmitting = true;
  btn.disabled = true;
  progressBox.style.display = "flex";
  progressText.innerText = "1/4 Generating unique simple-English quote...";

  try {
    const res = await protectedPost("/api/publish/generate-quote", { theme: selectedTheme || null });
    const data = await safeReadJson(res);

    if (!res.ok || !data.success) {
      throw new Error(data.error || "Failed to generate & publish Reel.");
    }

    if (data.async && data.jobId) {
      await pollPublishJob(data.jobId, (stage) => {
        progressText.innerText = stage;
      });
    }

    showToast("AI Quote 9:16 Reel published to Facebook successfully! 🎉", "success");

    // Reload history & scheduler
    loadPosts();
    loadSchedulerStatus();
  } catch (err) {
    showToast(err.message, "error", 7000);
  } finally {
    progressBox.style.display = "none";
    isSubmitting = false;
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

// ==========================================================================
// Action 3: Find From Internet & Publish Now (Internet Research)
// ==========================================================================
async function findFromInternetAndPublish() {
  if (isSubmitting) return;

  const btn = document.getElementById("btnFindAndPublish");
  const themeSelect = document.getElementById("researchThemeSelect");
  const selectedTheme = themeSelect ? themeSelect.value : "";
  const progressBox = document.getElementById("researchProgressInfo");
  const progressText = document.getElementById("researchProgressText");

  const originalText = btn.innerHTML;

  isSubmitting = true;
  btn.disabled = true;
  if (progressBox) progressBox.style.display = "flex";
  if (progressText) progressText.innerText = "1/4 Searching Wikiquote, Animechan & quote sites...";

  try {
    const res = await protectedPost("/api/publish/find-internet-quote", { theme: selectedTheme || null });
    const data = await safeReadJson(res);

    if (!res.ok || !data.success) {
      throw new Error(data.error || "Failed to find and publish Reel.");
    }

    let finalPost = data.post;
    if (data.async && data.jobId) {
      finalPost = await pollPublishJob(data.jobId, (stage) => {
        if (progressText) progressText.innerText = stage;
      });
    }

    const authorName = finalPost && finalPost.author ? `by ${finalPost.author}` : "from internet";
    showToast(`Published 9:16 Reel ${authorName} to Facebook! 🎉`, "success", 5000);

    // Reload history & scheduler
    loadPosts();
    loadSchedulerStatus();
  } catch (err) {
    showToast(err.message, "error", 7000);
  } finally {
    if (progressBox) progressBox.style.display = "none";
    isSubmitting = false;
    btn.disabled = false;
    btn.innerHTML = originalText;
  }
}

// ==========================================================================
// Section 3: Post History
// ==========================================================================
function setFilterStatus(status) {
  currentFilterStatus = status;

  document.querySelectorAll(".chip").forEach((chip) => {
    if (chip.getAttribute("data-status") === status) {
      chip.classList.add("active");
    } else {
      chip.classList.remove("active");
    }
  });

  loadPosts();
}

function resetFilters() {
  currentFilterStatus = "all";
  document.getElementById("historyDateFilter").value = "";
  setFilterStatus("all");
}

async function loadPosts() {
  const feed = document.getElementById("postsFeed");
  const dateVal = document.getElementById("historyDateFilter").value;

  try {
    let url = `/api/posts?status=${encodeURIComponent(currentFilterStatus)}`;
    if (dateVal) url += `&date=${encodeURIComponent(dateVal)}`;

    const res = await fetch(url);
    const json = await safeReadJson(res);

    if (!json.success) return;

    // Update filter counts
    if (json.stats) {
      document.getElementById("countAll").innerText = json.stats.total || 0;
      document.getElementById("countPublished").innerText = json.stats.published || 0;
      document.getElementById("countFailed").innerText = json.stats.failed || 0;
      document.getElementById("countProcessing").innerText = json.stats.processing || 0;
      document.getElementById("countScheduled").innerText = json.stats.scheduled || 0;
    }

    const posts = json.posts || [];

    if (posts.length === 0) {
      feed.innerHTML = `
        <div class="empty-state">
          <p>No posts found matching the selected filter.</p>
        </div>
      `;
      return;
    }

    feed.innerHTML = posts.map(renderPostCard).join("");
  } catch (err) {
    console.error("Error loading posts:", err);
    feed.innerHTML = `
      <div class="empty-state">
        <p style="color:#f87171;">Failed to load post history.</p>
      </div>
    `;
  }
}

function renderPostCard(post) {
  // Source classification & styling
  let sourceLabel = "Research (Verified)";
  let sourceBadgeClass = "badge-source-research";

  if (post.source === "user_written") {
    sourceLabel = "My Custom Quote";
    sourceBadgeClass = "badge-source-custom";
  } else if (post.source === "manual_ai") {
    sourceLabel = "AI Generated";
    sourceBadgeClass = "badge-source-ai";
  } else if (post.source === "research" || post.source === "automatic") {
    sourceLabel = "Research (Verified)";
    sourceBadgeClass = "badge-source-research";
  }

  // Status badge
  let statusBadgeClass = "badge-scheduled";
  let statusText = "Scheduled";

  if (post.status === "published") {
    statusBadgeClass = "badge-published";
    statusText = "Published";
  } else if (post.status === "processing") {
    statusBadgeClass = "badge-processing";
    statusText = "Processing...";
  } else if (post.status === "failed") {
    statusBadgeClass = "badge-failed";
    statusText = "Failed";
  }

  // IST Date Formatting
  const timeRaw = post.publishedAt || post.createdAt;
  const timeIST = timeRaw
    ? new Date(timeRaw).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
    : "—";

  // Cloudinary thumbnail or placeholder
  const hasImage = Boolean(post.imageUrl);
  const hasVideo = Boolean(post.videoUrl);
  const isReel = post.mediaType === "reel" || hasVideo;
  const imageTag = hasImage
    ? `<img src="${post.imageUrl}" alt="Quote Reel" class="post-card-thumb" loading="lazy" />`
    : `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#71717a;font-size:12px;">No Preview</div>`;

  const safeQuoteAttr = escapeHtml(post.quoteText).replace(/"/g, "&quot;");
  const safeVideoUrl = escapeHtml(post.videoUrl || "");
  const safeImageUrl = escapeHtml(post.imageUrl || "");
  const reelSec = post.durationSeconds || 5;

  return `
    <div class="post-card" id="post-${post.id}">
      <div class="post-card-thumb-wrapper" onclick="openImageModal('${safeImageUrl}', '${safeQuoteAttr}', '${escapeHtml(post.author || "")}', '${safeVideoUrl}')">
        ${imageTag}
        ${(hasImage || hasVideo) ? `<span class="thumb-zoom-icon">${isReel ? `▶ 9:16 • ${reelSec}s` : "🔍"}</span>` : ""}
      </div>

      <div class="post-card-content">
        <div>
          <div class="post-card-header">
            <span class="slot-badge ${statusBadgeClass}">${statusText}</span>
            <span class="badge-source ${sourceBadgeClass}">${sourceLabel}</span>
            ${isReel ? `<span class="badge-source">9:16 Reel • ${reelSec}s</span>` : ""}
          </div>

          <p class="post-quote-text">"${escapeHtml(post.quoteText)}"</p>
          ${post.author ? `<div class="post-quote-author">— ${escapeHtml(post.author)}</div>` : ""}
        </div>

        <div>
          <div class="post-card-meta">
            <div class="meta-row">
              <span class="meta-key">Time (IST):</span>
              <span class="meta-val">${timeIST}</span>
            </div>

            ${post.sourceUrl
      ? `
              <div class="meta-row">
                <span class="meta-key">Source:</span>
                <span class="meta-val">
                  <a href="${escapeHtml(post.sourceUrl)}" target="_blank" rel="noopener" class="source-link" title="Open verified original source">
                    ${escapeHtml(post.sourceSite || "Wikiquote")} ↗
                  </a>
                  ${post.verificationStatus === "verified" ? `<span class="verified-pill">Verified ✓</span>` : ""}
                </span>
              </div>
            `
      : ""
    }

            ${post.citation
      ? `
              <div class="meta-row">
                <span class="meta-key">Citation:</span>
                <span class="meta-val">${escapeHtml(post.citation)}</span>
              </div>
            `
      : ""
    }

            ${post.scheduledTime
      ? `
              <div class="meta-row">
                <span class="meta-key">Scheduled:</span>
                <span class="meta-val">${escapeHtml(post.scheduledTime)}</span>
              </div>
            `
      : ""
    }

            ${post.facebookPostId
      ? `
              <div class="meta-row">
                <span class="meta-key">Facebook:</span>
                <span class="meta-val">
                  <a href="${isReel ? `https://www.facebook.com/reel/${post.facebookPostId}` : `https://facebook.com/${post.facebookPostId}`}" target="_blank" rel="noopener" class="fb-link">
                    ${isReel ? "Reel" : "Post"} #${post.facebookPostId.split("_").pop()} ↗
                  </a>
                </span>
              </div>
            `
      : ""
    }
          </div>

          ${post.status === "failed" && post.errorMessage
      ? `
            <div class="post-error-banner">
              ⚠️ ${escapeHtml(post.errorMessage)}
            </div>
            <div class="post-card-actions">
              <button class="btn btn-secondary btn-sm" onclick="retryFailedPost('${post.id}')">
                Retry Post
              </button>
            </div>
          `
      : ""
    }
        </div>
      </div>
    </div>
  `;
}

async function retryFailedPost(postId) {
  if (isSubmitting) return;

  const card = document.getElementById(`post-${postId}`);
  const retryBtn = card ? card.querySelector("button") : null;

  if (retryBtn) {
    retryBtn.disabled = true;
    retryBtn.innerText = "Retrying...";
  }

  isSubmitting = true;

  try {
    const res = await protectedPost(`/api/posts/${postId}/retry`);
    const data = await safeReadJson(res);

    if (!res.ok || !data.success) {
      throw new Error(data.error || "Retry failed.");
    }

    if (data.async && data.jobId) {
      await pollPublishJob(data.jobId, (stage) => {
        if (retryBtn) retryBtn.innerText = stage.slice(0, 28);
      });
    }

    showToast("Reel retried and published successfully! 🎉", "success");
    loadPosts();
    loadSchedulerStatus();
  } catch (err) {
    showToast(err.message, "error", 6000);
    if (retryBtn) {
      retryBtn.disabled = false;
      retryBtn.innerText = "Retry Post";
    }
  } finally {
    isSubmitting = false;
  }
}

// ==========================================================================
// Section 4: Audit Drawer
// ==========================================================================
let auditLoaded = false;

async function toggleAuditDrawer() {
  const drawer = document.getElementById("auditDrawer");
  const label = document.getElementById("auditToggleLabel");

  if (drawer.style.display === "none") {
    drawer.style.display = "block";
    label.innerText = "Hide Audit Trail";
    if (!auditLoaded) loadAuditLogs();
  } else {
    drawer.style.display = "none";
    label.innerText = "View Audit Trail";
  }
}

async function loadAuditLogs() {
  const list = document.getElementById("auditList");

  try {
    const res = await fetch("/api/quotes?limit=30");
    const json = await safeReadJson(res);

    if (!json.success || !json.quotes || json.quotes.length === 0) {
      list.innerHTML = `<div class="empty-state">No quotes logged yet.</div>`;
      return;
    }

    auditLoaded = true;
    list.innerHTML = json.quotes
      .map((q) => {
        const isRejected = q.status === "rejected_duplicate";
        const dateStr = q.createdAt
          ? new Date(q.createdAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })
          : "";

        return `
        <div class="audit-item ${isRejected ? "rejected" : "accepted"}">
          <div class="audit-header">
            <span style="font-weight:600;color:${isRejected ? "#f87171" : "#34d399"};">
              ${isRejected ? "❌ REJECTED (Duplicate)" : "✅ ACCEPTED (Unique)"}
            </span>
            <span style="color:#71717a;">${dateStr} IST • ${escapeHtml(q.theme)}</span>
          </div>
          <div style="font-style:italic;">"${escapeHtml(q.text)}"</div>
          ${q.author ? `<div style="font-size:12px;color:#a1a1aa;margin-top:2px;">— ${escapeHtml(q.author)} ${q.sourceSite ? `(${escapeHtml(q.sourceSite)})` : ""}</div>` : ""}
          ${isRejected && q.rejectionReason
            ? `<div class="audit-reason">Reason: ${escapeHtml(q.rejectionReason)}</div>`
            : ""
          }
        </div>
      `;
      })
      .join("");
  } catch (err) {
    list.innerHTML = `<div class="empty-state" style="color:#f87171;">Failed to load audit trail.</div>`;
  }
}

// ==========================================================================
// Lightbox Modal
// ==========================================================================
function openImageModal(imageUrl, caption, author = "", videoUrl = "") {
  const mediaTarget = videoUrl || imageUrl;
  if (!mediaTarget) return;

  const modal = document.getElementById("imageModal");
  const modalImg = document.getElementById("modalImage");
  const modalVid = document.getElementById("modalVideo");
  const modalCap = document.getElementById("modalCaption");
  const modalLink = document.getElementById("modalExternalLink");

  if (videoUrl && modalVid) {
    modalImg.style.display = "none";
    modalImg.src = "";
    modalVid.style.display = "block";
    modalVid.src = videoUrl;
    modalVid.play().catch(() => { });
  } else {
    if (modalVid) {
      modalVid.pause();
      modalVid.src = "";
      modalVid.style.display = "none";
    }
    modalImg.style.display = "block";
    modalImg.src = imageUrl;
  }

  if (caption) {
    modalCap.innerText = author ? `"${caption}"\n— ${author}` : `"${caption}"`;
  } else {
    modalCap.innerText = "";
  }
  if (mediaTarget.startsWith("data:")) {
    modalLink.style.display = "none";
  } else {
    modalLink.style.display = "inline-flex";
    modalLink.href = mediaTarget;
  }
  modal.classList.add("active");
}

function closeImageModal() {
  const modal = document.getElementById("imageModal");
  const modalVid = document.getElementById("modalVideo");
  if (modalVid) {
    modalVid.pause();
    modalVid.src = "";
  }
  modal.classList.remove("active");
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeImageModal();
});

// ==========================================================================
// Toast Notifications
// ==========================================================================
function showToast(message, type = "info", duration = 4000) {
  const container = document.getElementById("toastContainer");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;

  const icon = type === "success" ? "✅" : type === "error" ? "❌" : "ℹ️";
  toast.innerHTML = `<span>${icon}</span> <span>${escapeHtml(message)}</span>`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(-10px)";
    toast.style.transition = "all 0.25s ease";
    setTimeout(() => toast.remove(), 250);
  }, duration);
}

// ==========================================================================
// Utilities
// ==========================================================================
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ==========================================================================
// Progressive Web App (PWA) Support
// ==========================================================================
let deferredPrompt = null;

function isPWAStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true ||
    document.referrer.includes("android-app://")
  );
}

// Register Service Worker for PWA installation & offline shell
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        console.log("[PWA] Service Worker registered with scope:", reg.scope);
      })
      .catch((err) => {
        console.error("[PWA] Service Worker registration failed:", err);
      });
  });
}

// Capture Chrome native install prompt
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  console.log("[PWA] Native install prompt event captured");

  if (!isPWAStandalone()) {
    const headerBtn = document.getElementById("pwaInstallHeaderBtn");
    const mobileBanner = document.getElementById("pwaMobileBanner");

    if (headerBtn) headerBtn.style.display = "inline-flex";
    if (mobileBanner && !sessionStorage.getItem("pwaBannerDismissed")) {
      mobileBanner.style.display = "flex";
    }
  }
});

// Trigger Native Install Prompt
async function triggerPWAInstall() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    console.log("[PWA] Install prompt outcome:", choice.outcome);

    if (choice.outcome === "accepted") {
      hidePWAInstallUI();
      showToast("Installing Everytime Winning...", "info");
    }
    deferredPrompt = null;
  } else {
    // Helpful guide for iOS Safari or browsers without beforeinstallprompt
    if (/iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase())) {
      showToast("To install on iOS: tap the Share button (⎋) and select 'Add to Home Screen'", "info", 6000);
    } else {
      showToast("To install: open your browser menu (⋮) and tap 'Install App' or 'Add to Home Screen'.", "info", 5000);
    }
  }
}

function dismissPWABanner() {
  const mobileBanner = document.getElementById("pwaMobileBanner");
  if (mobileBanner) mobileBanner.style.display = "none";
  sessionStorage.setItem("pwaBannerDismissed", "true");
}

function hidePWAInstallUI() {
  const headerBtn = document.getElementById("pwaInstallHeaderBtn");
  const mobileBanner = document.getElementById("pwaMobileBanner");
  if (headerBtn) headerBtn.style.display = "none";
  if (mobileBanner) mobileBanner.style.display = "none";
}

// Installation complete event
window.addEventListener("appinstalled", () => {
  console.log("[PWA] Everytime Winning installed successfully!");
  hidePWAInstallUI();
  showToast("Everytime Winning installed to Home Screen! 🎉", "success");
});

// Check standalone mode on load
document.addEventListener("DOMContentLoaded", () => {
  if (isPWAStandalone()) {
    hidePWAInstallUI();
  }
});
