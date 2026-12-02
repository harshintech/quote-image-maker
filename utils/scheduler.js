const storage = require("./storage");
const quoteService = require("./quoteService");
const researchService = require("./researchService");
const publisher = require("./publisher");

const SCHEDULE_TIMES = [
  "01:00", "03:00", "05:00",
  "09:00", "10:00", "11:00", "12:00",
  "13:00", "15:00", "17:00", "18:00", "20:00", "22:00",
];

const TIME_LABELS = {
  "01:00": "1:00 AM",
  "03:00": "3:00 AM",
  "05:00": "5:00 AM",
  "09:00": "9:00 AM",
  "10:00": "10:00 AM",
  "11:00": "11:00 AM",
  "12:00": "12:00 PM",
  "13:00": "1:00 PM",
  "15:00": "3:00 PM",
  "17:00": "5:00 PM",
  "18:00": "6:00 PM",
  "20:00": "8:00 PM",
  "22:00": "10:00 PM",
};

/**
 * Returns current IST time components
 */
function getISTParts(d = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(d);
  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const timeStr = `${map.hour}:${map.minute}`;
  const hour = parseInt(map.hour, 10);
  const minute = parseInt(map.minute, 10);
  const currentTotalMinutes = hour * 60 + minute;

  // Format 12-hour display string
  const hour12 = hour % 12 || 12;
  const ampm = hour >= 12 ? "PM" : "AM";
  const displayTime = `${hour12}:${map.minute} ${ampm} IST`;

  return { dateStr, timeStr, hour, minute, currentTotalMinutes, displayTime };
}

/**
 * Converts "HH:MM" to total minutes from midnight
 */
function timeToMinutes(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Ensures today's slots exist in persistent state
 */
function ensureTodaySlots(dateStr, currentTotalMinutes) {
  const state = storage.getSchedulerState();
  let stateModified = false;

  for (const timeStr of SCHEDULE_TIMES) {
    const slotId = `${dateStr}_${timeStr}`;
    if (!state.slots[slotId]) {
      const slotMinutes = timeToMinutes(timeStr);
      // If server boots when this time has already passed by more than 15 minutes, mark missed
      // to avoid posting historical slots in a burst.
      const initialStatus =
        slotMinutes + 15 < currentTotalMinutes ? "missed" : "scheduled";

      state.slots[slotId] = {
        id: slotId,
        date: dateStr,
        time: timeStr,
        label: TIME_LABELS[timeStr],
        status: initialStatus,
        postId: null,
        error: null,
        createdAt: new Date().toISOString(),
      };
      stateModified = true;
    }
  }

  if (stateModified) {
    storage.updateSchedulerState({ slots: state.slots });
  }

  return state.slots;
}

let isTickRunning = false;

/**
 * Checks and executes any due scheduled slots
 */
async function tick() {
  if (isTickRunning) {
    return;
  }
  isTickRunning = true;
  try {
    const state = storage.getSchedulerState();

    const { dateStr, timeStr, currentTotalMinutes, displayTime } = getISTParts();

    // Ensure slots for today exist
    const slots = ensureTodaySlots(dateStr, currentTotalMinutes);

    // If scheduler is paused, don't execute slots
    if (!state.isActive) {
      return;
    }

    // Check each slot for today
    for (const timeStrOfSlot of SCHEDULE_TIMES) {
      const slotId = `${dateStr}_${timeStrOfSlot}`;
      const slot = slots[slotId];

      if (!slot) continue;

      const slotMinutes = timeToMinutes(timeStrOfSlot);

      // Check if slot is due:
      // Current time has reached the slot, and is within 15 minutes window
      if (
        slot.status === "scheduled" &&
        currentTotalMinutes >= slotMinutes &&
        currentTotalMinutes <= slotMinutes + 15
      ) {
        console.log(
          `[Scheduler] ⏰ Slot ${slotId} (${TIME_LABELS[timeStrOfSlot]}) is due at ${displayTime}. Executing...`
        );

        await executeScheduledSlot(slotId, timeStrOfSlot, dateStr);
      } else if (
        slot.status === "scheduled" &&
        currentTotalMinutes > slotMinutes + 15
      ) {
        // Missed window while offline
        console.log(
          `[Scheduler] ⏭️ Slot ${slotId} was missed (>15m past). Marking as missed.`
        );
        storage.setSlot(slotId, { status: "missed" });
      }
    }
  } catch (err) {
    console.error("[Scheduler] Error in tick:", err.message);
  } finally {
    isTickRunning = false;
  }
}

/**
 * Executes a single scheduled slot using the Research-Based Quote Engine
 * (Searches permitted internet sources, strictly NO AI-invented quotes)
 */
async function executeScheduledSlot(slotId, timeStr, dateStr) {
  // Prevent concurrent execution alongside manual publishing
  if (!publisher.acquireLock()) {
    console.log(`[Scheduler] ⏳ Publishing lock busy; deferring slot ${slotId} to next tick.`);
    return;
  }

  // Mark slot as processing
  storage.setSlot(slotId, { status: "processing", error: null });

  const label = TIME_LABELS[timeStr];
  const humanScheduledTime = `${dateStr} ${label} IST`;

  try {
    console.log(`[Scheduler] 🔍 Researching authentic quote from internet sources for slot ${slotId}...`);
    
    // Attempt research with up to 3 retry rounds across different themes if needed
    let researchResult = null;
    let researchError = null;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        console.log(`[Scheduler] Research search attempt ${attempt}/${maxAttempts} for slot ${slotId}...`);
        researchResult = await researchService.findAndVerifyResearchQuote();
        if (researchResult && researchResult.quote) {
          break;
        }
      } catch (searchErr) {
        researchError = searchErr;
        console.warn(`[Scheduler] Search attempt ${attempt} failed: ${searchErr.message}`);
      }
    }

    if (!researchResult) {
      throw new Error(`Research failed after ${maxAttempts} attempts: ${researchError ? researchError.message : "No eligible quotes found."}`);
    }

    const { quote, author, theme, quoteRecord, researchMeta } = researchResult;

    // Publish to Facebook Page "Everytime Winning"
    console.log(`[Scheduler] 🚀 Publishing authentic quote by ${author} for slot ${slotId} to Facebook...`);
    const post = await publisher.publishQuote({
      quoteText: quote,
      author: author,
      source: "research",
      theme: theme,
      quoteId: quoteRecord.id,
      scheduledSlot: slotId,
      scheduledTime: humanScheduledTime,
      researchMeta: researchMeta,
    });

    // Mark slot as published
    storage.setSlot(slotId, {
      status: "published",
      postId: post.id,
      error: null,
      publishedAt: new Date().toISOString(),
    });

    console.log(`[Scheduler] ✅ Successfully published research quote for slot ${slotId}! Post #${post.id}`);
  } catch (err) {
    console.error(`[Scheduler] ❌ Failed to execute slot ${slotId}:`, err.message);

    storage.setSlot(slotId, {
      status: "failed",
      error: err.message,
    });
  } finally {
    publisher.releaseLock();
  }
}

/**
 * Recovers any slot stuck in 'processing' when server was rebooted
 */
function recoverStuckSlots() {
  const state = storage.getSchedulerState();
  let modified = false;

  for (const slotId in state.slots) {
    if (state.slots[slotId].status === "processing") {
      state.slots[slotId].status = "failed";
      state.slots[slotId].error = "Interrupted by server reboot or sudden termination.";
      modified = true;
    }
  }

  if (modified) {
    storage.updateSchedulerState({ slots: state.slots });
  }
}

/**
 * Retrieves the comprehensive scheduler dashboard status
 */
function getDashboardStatus() {
  const state = storage.getSchedulerState();
  const { dateStr, currentTotalMinutes, displayTime } = getISTParts();

  ensureTodaySlots(dateStr, currentTotalMinutes);
  const refreshedState = storage.getSchedulerState();

  const todaySchedule = SCHEDULE_TIMES.map((timeStr) => {
    const slotId = `${dateStr}_${timeStr}`;
    const slot = refreshedState.slots[slotId] || {
      id: slotId,
      date: dateStr,
      time: timeStr,
      label: TIME_LABELS[timeStr],
      status: "scheduled",
    };

    // Attach post info if available
    let post = null;
    if (slot.postId) {
      post = storage.getPostById(slot.postId);
    }

    return {
      slotId,
      time: timeStr,
      label: TIME_LABELS[timeStr],
      status: slot.status,
      error: slot.error || null,
      post: post
        ? {
            id: post.id,
            quoteText: post.quoteText,
            imageUrl: post.imageUrl,
            publishedAt: post.publishedAt,
            facebookPostId: post.facebookPostId,
          }
        : null,
    };
  });

  // Calculate next scheduled slot
  let nextSlot = null;
  for (const slot of todaySchedule) {
    const slotMinutes = timeToMinutes(slot.time);
    if (slot.status === "scheduled" && slotMinutes > currentTotalMinutes) {
      nextSlot = {
        label: slot.label,
        time: slot.time,
        minutesRemaining: slotMinutes - currentTotalMinutes,
      };
      break;
    }
  }

  // If no more slots today, next is tomorrow at 1:00 AM
  if (!nextSlot) {
    nextSlot = {
      label: "Tomorrow 1:00 AM",
      time: "01:00",
      minutesRemaining: 24 * 60 - currentTotalMinutes + timeToMinutes("01:00"),
    };
  }

  const todayPublishedCount = todaySchedule.filter((s) => s.status === "published").length;
  const remainingCount = todaySchedule.filter((s) => s.status === "scheduled").length;

  const lastSuccessfulPost = refreshedState.lastSuccessPostId
    ? storage.getPostById(refreshedState.lastSuccessPostId)
    : null;

  const lastFailedPost = refreshedState.lastFailPostId
    ? storage.getPostById(refreshedState.lastFailPostId)
    : null;

  return {
    isActive: refreshedState.isActive,
    timezone: "Asia/Kolkata",
    todayDate: dateStr,
    currentTimeIST: displayTime,
    todaySchedule,
    nextSlot,
    todayPublishedCount,
    remainingCount,
    totalDailySlots: SCHEDULE_TIMES.length,
    lastSuccessfulPost,
    lastFailedPost,
  };
}

/**
 * Toggles scheduler active state
 */
function toggleActive(active) {
  const newActive = active !== undefined ? Boolean(active) : !storage.getSchedulerState().isActive;
  storage.updateSchedulerState({ isActive: newActive });
  console.log(`[Scheduler] Scheduler status changed: ${newActive ? "ACTIVE" : "PAUSED"}`);
  return newActive;
}

// Start background loop
let timerInterval = null;

function startScheduler() {
  recoverStuckSlots();
  storage.recoverStaleProcessingPosts();

  console.log("⏰ [Scheduler] Background Scheduler initiated (IST - Asia/Kolkata)");
  console.log("⏰ [Scheduler] Schedule (13 daily slots): 1, 3, 5, 9, 10, 11 AM, 12 PM, 1, 3, 5, 6, 8, 10 PM");

  // Run initial check
  tick();

  // Tick every 30 seconds
  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(tick, 30 * 1000);
}

function stopScheduler() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

module.exports = {
  startScheduler,
  stopScheduler,
  tick,
  getDashboardStatus,
  toggleActive,
  getISTParts,
  SCHEDULE_TIMES,
  TIME_LABELS,
};
