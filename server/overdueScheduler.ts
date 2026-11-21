import { db } from "../src/lib/firebase";
import { collection, getDocs, doc, updateDoc } from "firebase/firestore";
import { Group } from "../src/types";
import { buildCheckEmbed, buildOverdueEmbed, fetchGroupData } from "./discordBotService";

// Helper to validate Discord Webhook URL
function isValidDiscordWebhookUrl(url?: string): boolean {
  if (!url || typeof url !== "string") return false;
  return (
    url.startsWith("https://discord.com/api/webhooks/") ||
    url.startsWith("https://discordapp.com/api/webhooks/") ||
    url.startsWith("https://ptb.discord.com/api/webhooks/") ||
    url.startsWith("https://canary.discord.com/api/webhooks/")
  );
}

// All 24 hourly time slots (00:00 to 23:00)
export const ALL_HOURLY_SLOTS: string[] = Array.from({ length: 24 }, (_, i) => {
  const h = String(i).padStart(2, "0");
  return `${h}:00`;
});

// Default slots if none selected by user
export const DEFAULT_SCHEDULED_SLOTS: string[] = [
  "06:00",
  "09:00",
  "12:00",
  "15:00",
  "18:00",
  "20:00",
];

// Scheduled time slots in Bangkok Time (UTC+7) - retained for backward compatibility
export interface ScheduledTimeSlot {
  hour: number;
  minute: number;
  label: string;
}

export const SCHEDULED_BANGKOK_TIME_SLOTS: ScheduledTimeSlot[] = [
  { hour: 6, minute: 0, label: "06:00" },
  { hour: 9, minute: 0, label: "09:00" },
  { hour: 11, minute: 30, label: "11:30" },
  { hour: 12, minute: 0, label: "12:00" },
  { hour: 15, minute: 0, label: "15:00" },
  { hour: 20, minute: 0, label: "20:00" },
];

export const SCHEDULED_TIME_SLOT_LABELS = SCHEDULED_BANGKOK_TIME_SLOTS.map((s) => s.label);
export const SCHEDULED_BANGKOK_HOURS = [6, 9, 11, 12, 15, 20];

/**
 * Parse HH:MM to total minutes
 */
export function parseSlotTotalMinutes(slot: string): number {
  const [hStr, mStr] = (slot || "").split(":");
  const h = parseInt(hStr, 10) || 0;
  const m = parseInt(mStr, 10) || 0;
  return h * 60 + m;
}

/**
 * Retrieve configured schedule slots for a group
 */
export function getGroupConfiguredSlots(group: Group): string[] {
  if (Array.isArray(group.discordOverdueScheduleSlots) && group.discordOverdueScheduleSlots.length > 0) {
    return group.discordOverdueScheduleSlots;
  }
  return DEFAULT_SCHEDULED_SLOTS;
}

/**
 * Get current time details in Asia/Bangkok
 */
export function getBangkokTimeDetails(): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dateKey: string;
  timeLabel: string;
  totalMinutes: number;
} {
  const now = new Date();
  const bkkFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = bkkFormatter.formatToParts(now);
  const getPart = (type: string) => parts.find((p) => p.type === type)?.value || "0";

  const year = parseInt(getPart("year"), 10);
  const month = parseInt(getPart("month"), 10);
  const day = parseInt(getPart("day"), 10);
  const hour = parseInt(getPart("hour"), 10);
  const minute = parseInt(getPart("minute"), 10);

  const monthStr = String(month).padStart(2, "0");
  const dayStr = String(day).padStart(2, "0");
  const hourStr = String(hour).padStart(2, "0");
  const minStr = String(minute).padStart(2, "0");

  return {
    year,
    month,
    day,
    hour,
    minute,
    dateKey: `${year}-${monthStr}-${dayStr}`,
    timeLabel: `${hourStr}:${minStr}`,
    totalMinutes: hour * 60 + minute,
  };
}

/**
 * Get closest or current slot label based on current Bangkok time
 */
export function getClosestOrCurrentSlotLabel(bkk = getBangkokTimeDetails()): string {
  const currentTotalMinutes = bkk.totalMinutes;
  let closestSlot = SCHEDULED_BANGKOK_TIME_SLOTS[0];
  let minDiff = Infinity;

  for (const slot of SCHEDULED_BANGKOK_TIME_SLOTS) {
    const slotMinutes = slot.hour * 60 + slot.minute;
    const diff = Math.abs(currentTotalMinutes - slotMinutes);
    if (diff < minDiff) {
      minDiff = diff;
      closestSlot = slot;
    }
  }

  return closestSlot.label;
}

/**
 * Find all scheduled slots whose start time has arrived today up to this minute
 */
export function getReachedSlotsToday(bkk = getBangkokTimeDetails()): ScheduledTimeSlot[] {
  const currentTotal = bkk.totalMinutes;
  return SCHEDULED_BANGKOK_TIME_SLOTS.filter((s) => s.hour * 60 + s.minute <= currentTotal);
}

/**
 * Send payload to Discord with automatic retry, timeout, and 429 rate limit backoff
 */
async function sendToDiscordWithRetry(
  url: string,
  payload: any,
  maxRetries = 3
): Promise<{ ok: boolean; status: number; text: string }> {
  let attempt = 0;
  let lastError = "";
  let lastStatus = 0;

  while (attempt < maxRetries) {
    attempt++;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const text = await res.text();
      lastStatus = res.status;

      if (res.ok) {
        return { ok: true, status: res.status, text };
      }

      // Handle Discord 429 Rate Limit
      if (res.status === 429) {
        let retryAfterMs = 2500;
        try {
          const parsed = JSON.parse(text);
          if (parsed.retry_after) {
            retryAfterMs = Math.ceil(Number(parsed.retry_after) * 1000) + 300;
          }
        } catch (_) {}
        console.warn(`[AutoOverdue] Discord 429 rate limited. Sleeping ${retryAfterMs}ms before attempt ${attempt + 1}/${maxRetries}...`);
        await new Promise((r) => setTimeout(r, retryAfterMs));
        continue;
      }

      // 5xx Server errors
      if (res.status >= 500 && attempt < maxRetries) {
        console.warn(`[AutoOverdue] Discord 5xx (${res.status}). Waiting 2s before retry ${attempt + 1}/${maxRetries}...`);
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }

      return { ok: false, status: res.status, text };
    } catch (err: any) {
      lastError = err.message || String(err);
      console.warn(`[AutoOverdue] Discord fetch error (attempt ${attempt}/${maxRetries}):`, lastError);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }

  return { ok: false, status: lastStatus || 500, text: lastError || "Network timeout or connection error" };
}

/**
 * Broadcast overdue report to Discord Webhook for a specific group
 */
export async function sendOverdueBroadcastForGroup(
  group: Group,
  triggerReason: string = "scheduled",
  targetTimeSlot?: string
): Promise<{ success: boolean; error?: string; unpaidCount?: number }> {
  if (!group.discordOverdueWebhookUrl || !isValidDiscordWebhookUrl(group.discordOverdueWebhookUrl)) {
    return { success: false, error: "No valid overdue webhook URL configured" };
  }

  try {
    const data = await fetchGroupData(group.id);
    if (!data || !data.group) {
      return { success: false, error: "Group not found" };
    }

    const { members, transactions } = data;
    const embed = buildOverdueEmbed(data.group, members, transactions, "current");

    const timeSlotLabel = targetTimeSlot ? `รอบเวลา ${targetTimeSlot} น.` : "";
    if (timeSlotLabel) {
      embed.description = `⏰ **แจ้งเตือนยอดค้างอัตโนมัติประจำวัน (${timeSlotLabel})**\n\n${embed.description || ""}`;
    }

    const payload: Record<string, any> = {
      username: `แจ้งเตือนยอดค้าง • ${data.group.name || "ก๊วนออมเงิน"}`,
      avatar_url: "https://cdn-icons-png.flaticon.com/512/5501/5501375.png",
      embeds: [embed],
    };

    if (data.group.discordOverdueMentionText?.trim()) {
      payload.content = data.group.discordOverdueMentionText.trim();
    }

    const discordResult = await sendToDiscordWithRetry(group.discordOverdueWebhookUrl.trim(), payload, 3);

    if (!discordResult.ok) {
      return { success: false, error: `Discord HTTP ${discordResult.status}: ${discordResult.text}` };
    }

    // Update sent slot tracking in Firestore
    const bkk = getBangkokTimeDetails();
    const effectiveSlot = targetTimeSlot || getClosestOrCurrentSlotLabel(bkk);
    const slotKey = `${bkk.dateKey}_${effectiveSlot}`;

    try {
      const existingSent: string[] = Array.isArray(group.discordSentSlotsToday) ? [...group.discordSentSlotsToday] : [];
      const todaySent = existingSent.filter((k) => k.startsWith(bkk.dateKey));
      if (!todaySent.includes(slotKey)) {
        todaySent.push(slotKey);
      }

      await updateDoc(doc(db, "groups", group.id), {
        discordLastAutoOverdueBroadcast: new Date().toISOString(),
        discordLastAutoOverdueSlot: effectiveSlot,
        lastAutoOverdueSlotKey: slotKey,
        discordSentSlotsToday: todaySent,
      });

      // Keep in-memory cache synchronized to avoid re-dispatching
      const cached = cachedGroups.find((g) => g.id === group.id);
      if (cached) {
        cached.discordLastAutoOverdueBroadcast = new Date().toISOString();
        cached.discordLastAutoOverdueSlot = effectiveSlot;
        cached.lastAutoOverdueSlotKey = slotKey;
        cached.discordSentSlotsToday = todaySent;
      }
    } catch (updateErr: any) {
      if (isQuotaError(updateErr)) {
        quotaBlockedUntilMs = Date.now() + QUOTA_BACKOFF_MS;
      }
      // Still mark in-memory cache so we don't spam Discord if Firestore write failed
      const cached = cachedGroups.find((g) => g.id === group.id);
      if (cached) {
        const existingSent: string[] = Array.isArray(cached.discordSentSlotsToday) ? [...cached.discordSentSlotsToday] : [];
        const todaySent = existingSent.filter((k) => k.startsWith(bkk.dateKey));
        if (!todaySent.includes(slotKey)) todaySent.push(slotKey);
        cached.discordSentSlotsToday = todaySent;
        cached.lastAutoOverdueSlotKey = slotKey;
      }
      console.warn(`[AutoOverdue] Failed to update sent status for group ${group.id}:`, updateErr?.message || updateErr);
    }

    return { success: true };
  } catch (err: any) {
    if (isQuotaError(err)) {
      quotaBlockedUntilMs = Date.now() + QUOTA_BACKOFF_MS;
      console.warn(`[AutoOverdue] Firestore quota exceeded while broadcasting group ${group.id}. Backing off 30 minutes.`);
    } else {
      console.error(`[AutoOverdue] Error broadcasting for group ${group.id}:`, err);
    }
    return { success: false, error: err.message };
  }
}

const GROUPS_CACHE_TTL_MS = 15 * 60 * 1000; // Refresh group metadata at most once every 15 minutes
const MIN_AUTO_CHECK_GAP_MS = 3 * 60 * 1000; // Coalesce client heartbeat / cron pings
const DISPATCH_FAIL_COOLDOWN_MS = 15 * 60 * 1000; // Avoid retry storms on failing webhooks
const QUOTA_BACKOFF_MS = 30 * 60 * 1000; // Back off 30m if Firestore quota limit is reached

let cachedGroups: Group[] = [];
let lastGroupsFetchMs = 0;
let lastAutoCheckMs = 0;
let quotaBlockedUntilMs = 0;
const failedDispatchCooldown = new Map<string, number>();

function isQuotaError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || err || "").toLowerCase();
  return code.includes("resource-exhausted") || msg.includes("quota") || msg.includes("resource_exhausted");
}

function getPendingSlotsForGroup(
  group: Group,
  bkk: ReturnType<typeof getBangkokTimeDetails>,
  forceTimeSlot?: string,
  bypassDedup: boolean = false
): string[] {
  const isWebhookConfigured = Boolean(group.discordOverdueWebhookUrl?.trim());
  const isEnabled = group.discordOverdueWebhookEnabled ?? isWebhookConfigured;
  const isAutoScheduleEnabled = group.discordOverdueAutoSchedule ?? true;

  if (!isWebhookConfigured || !isEnabled) return [];
  if (!bypassDedup && !isAutoScheduleEnabled) return [];

  const groupSlots = getGroupConfiguredSlots(group);
  const slotsToSend: string[] = [];
  const nowMs = Date.now();

  if (forceTimeSlot) {
    const targetKey = `${bkk.dateKey}_${forceTimeSlot}`;
    const hasAlreadySent =
      !bypassDedup &&
      (group.discordSentSlotsToday?.includes(targetKey) || group.lastAutoOverdueSlotKey === targetKey);
    const cooldownUntil = failedDispatchCooldown.get(`${group.id}_${targetKey}`) || 0;
    if (!hasAlreadySent && (bypassDedup || nowMs >= cooldownUntil)) {
      slotsToSend.push(forceTimeSlot);
    }
  } else {
    for (const slotLabel of groupSlots) {
      const slotMinutes = parseSlotTotalMinutes(slotLabel);
      if (slotMinutes <= bkk.totalMinutes) {
        const slotKey = `${bkk.dateKey}_${slotLabel}`;
        const alreadySent =
          !bypassDedup &&
          (group.discordSentSlotsToday?.includes(slotKey) || group.lastAutoOverdueSlotKey === slotKey);
        const cooldownUntil = failedDispatchCooldown.get(`${group.id}_${slotKey}`) || 0;
        if (!alreadySent && (bypassDedup || nowMs >= cooldownUntil)) {
          slotsToSend.push(slotLabel);
        }
      }
    }

    if (bypassDedup && slotsToSend.length === 0) {
      slotsToSend.push(getClosestOrCurrentSlotLabel(bkk));
    }
  }

  return slotsToSend;
}

/**
 * Check and execute scheduled overdue broadcasts for all enabled groups.
 * Uses an in-memory 15-minute group cache so routine ticks cost zero Firestore reads
 * unless the cache expires or a scheduled slot actually becomes due.
 */
export async function executeScheduledOverdueBroadcast(
  forceTimeSlot?: string,
  bypassDedup: boolean = false
): Promise<{ checked: number; sent: number; timeSlot: string; details: any[] }> {
  const bkk = getBangkokTimeDetails();
  const timeSlot = forceTimeSlot || getClosestOrCurrentSlotLabel(bkk);
  const nowMs = Date.now();

  if (!bypassDedup && nowMs < quotaBlockedUntilMs) {
    return { checked: 0, sent: 0, timeSlot, details: [] };
  }

  const cacheFresh = cachedGroups.length > 0 && nowMs - lastGroupsFetchMs < GROUPS_CACHE_TTL_MS;
  const cachedHasPending = cacheFresh && cachedGroups.some((g) => getPendingSlotsForGroup(g, bkk, forceTimeSlot, bypassDedup).length > 0);

  if (!bypassDedup && !forceTimeSlot && cacheFresh && !cachedHasPending) {
    // Nothing due yet and cache is fresh -> zero Firestore reads
    return { checked: 0, sent: 0, timeSlot, details: [] };
  }

  if (!bypassDedup && !forceTimeSlot && !cachedHasPending && nowMs - lastAutoCheckMs < MIN_AUTO_CHECK_GAP_MS) {
    return { checked: 0, sent: 0, timeSlot, details: [] };
  }

  lastAutoCheckMs = nowMs;

  let checkedCount = 0;
  let sentCount = 0;
  const details: any[] = [];

  try {
    // Refresh groups from Firestore only when forced, cache expired, or a due slot needs latest dedup state
    let groupsList = cachedGroups;
    if (bypassDedup || forceTimeSlot || !cacheFresh || cachedHasPending) {
      const groupsSnap = await getDocs(collection(db, "groups"));
      groupsList = groupsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as Group));
      cachedGroups = groupsList;
      lastGroupsFetchMs = Date.now();
    }

    for (const group of groupsList) {
      const slotsToSend = getPendingSlotsForGroup(group, bkk, forceTimeSlot, bypassDedup);
      if (slotsToSend.length === 0) {
        continue;
      }

      checkedCount++;

      // Execute dispatch for each slot needing to be sent
      for (let i = 0; i < slotsToSend.length; i++) {
        const slotLabel = slotsToSend[i];
        console.log(`[AutoOverdue] 🚀 Dispatching overdue notification for group "${group.name || group.id}" (Slot ${slotLabel})...`);

        const result = await sendOverdueBroadcastForGroup(group, "scheduled", slotLabel);

        details.push({
          groupId: group.id,
          groupName: group.name,
          slot: slotLabel,
          success: result.success,
          error: result.error,
        });

        if (result.success) {
          sentCount++;
        } else {
          failedDispatchCooldown.set(
            `${group.id}_${bkk.dateKey}_${slotLabel}`,
            Date.now() + DISPATCH_FAIL_COOLDOWN_MS
          );
        }

        // Space out multiple dispatches to prevent Discord rate-limiting
        if (i < slotsToSend.length - 1) {
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
    }
  } catch (err: any) {
    if (isQuotaError(err)) {
      quotaBlockedUntilMs = Date.now() + QUOTA_BACKOFF_MS;
      console.warn("[AutoOverdue] Firestore daily read quota reached; pausing auto-checks for 30 minutes.");
    } else {
      console.error("[AutoOverdue] Error scanning groups:", err);
    }
  }

  return { checked: checkedCount, sent: sentCount, timeSlot, details };
}

/**
 * Service to manage background periodic scheduler (60s clock check, 15m Firestore cache)
 */
class OverdueSchedulerService {
  private intervalId: NodeJS.Timeout | null = null;
  private isChecking = false;

  start() {
    if (this.intervalId) return;

    console.log("[AutoOverdue Scheduler] Started background daemon (60s clock check, 15m cache).");

    // Initial check after 15 seconds
    setTimeout(() => {
      this.checkTick().catch((err) => console.error("[AutoOverdue] Initial check error:", err));
    }, 15000);

    // Check clock once per minute (reads Firestore only when cache expires or slot is due)
    this.intervalId = setInterval(() => {
      this.checkTick().catch((err) => console.error("[AutoOverdue Scheduler] Tick error:", err));
    }, 60000);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  async checkTick(forceTimeSlot?: string, bypassDedup: boolean = false): Promise<{ checked: number; sent: number; timeSlot: string; details: any[] } | null> {
    if (this.isChecking) return null;
    this.isChecking = true;

    try {
      return await executeScheduledOverdueBroadcast(forceTimeSlot, bypassDedup);
    } finally {
      this.isChecking = false;
    }
  }

  getStatus() {
    const bkk = getBangkokTimeDetails();
    const reachedSlots = ALL_HOURLY_SLOTS.filter((s) => parseSlotTotalMinutes(s) <= bkk.totalMinutes);

    return {
      running: Boolean(this.intervalId),
      bangkokTime: `${bkk.dateKey} ${bkk.timeLabel}`,
      bangkokHour: bkk.hour,
      bangkokMinute: bkk.minute,
      allHourlySlots: ALL_HOURLY_SLOTS,
      defaultSlots: DEFAULT_SCHEDULED_SLOTS,
      scheduledHours: SCHEDULED_BANGKOK_HOURS,
      scheduledSlots: DEFAULT_SCHEDULED_SLOTS,
      reachedSlotsToday: reachedSlots,
      quotaPaused: Date.now() < quotaBlockedUntilMs,
    };
  }
}

/**
 * Reset today's sent slots so the scheduled rounds can be tested or re-sent today
 */
export async function resetTodaySentSlots(groupId?: string): Promise<{ success: boolean; count: number }> {
  try {
    const snap = await getDocs(collection(db, "groups"));
    let count = 0;
    for (const d of snap.docs) {
      if (groupId && d.id !== groupId) continue;
      await updateDoc(doc(db, "groups", d.id), {
        discordSentSlotsToday: [],
        lastAutoOverdueSlotKey: "",
      });
      const cached = cachedGroups.find((g) => g.id === d.id);
      if (cached) {
        cached.discordSentSlotsToday = [];
        cached.lastAutoOverdueSlotKey = "";
      }
      count++;
    }
    failedDispatchCooldown.clear();
    return { success: true, count };
  } catch (err: any) {
    console.error("[AutoOverdue] Error resetting sent slots:", err);
    return { success: false, count: 0 };
  }
}

export const overdueScheduler = new OverdueSchedulerService();
