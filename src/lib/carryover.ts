import { Group, GroupRuleSnapshot, LateFeeMode, LateFeeUnit, Transaction } from "../types";

export const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface LateFeeOptions {
  mode?: LateFeeMode;
  increment?: number;
  unit?: LateFeeUnit;
  incrementUnit?: LateFeeUnit;
  effectiveFrom?: string;
  ruleHistory?: GroupRuleSnapshot[];
  nowMs?: number;
}

export function getGroupLateFeeOptions(
  group?: Pick<
    Group,
    "lateFeeMode" | "lateFeeIncrement" | "lateFeeUnit" | "lateFeeIncrementUnit" | "lateFeeEffectiveFrom" | "ruleHistory"
  > | null
): LateFeeOptions {
  const unit: LateFeeUnit = group?.lateFeeUnit === "day" ? "day" : "week";
  const incrementUnit: LateFeeUnit =
    group?.lateFeeIncrementUnit === "day" || group?.lateFeeIncrementUnit === "week"
      ? group.lateFeeIncrementUnit
      : unit;
  return {
    mode: group?.lateFeeMode === "progressive" ? "progressive" : "flat",
    increment: Math.max(0, roundBaht(toAmount(group?.lateFeeIncrement ?? 0))),
    unit,
    incrementUnit,
    effectiveFrom: group?.lateFeeEffectiveFrom,
    ruleHistory: Array.isArray(group?.ruleHistory) ? group.ruleHistory : undefined,
  };
}

export function buildUpdatedRuleHistory(
  existingGroup:
    | Pick<
        Group,
        | "createdAt"
        | "targetAmountPerMember"
        | "lateFeePerWeek"
        | "lateFeeMode"
        | "lateFeeIncrement"
        | "lateFeeUnit"
        | "lateFeeIncrementUnit"
        | "ruleHistory"
      >
    | undefined,
  nextRuleInput: {
    targetAmountPerMember: number;
    lateFeePerWeek: number;
    lateFeeMode: LateFeeMode;
    lateFeeIncrement: number;
    lateFeeUnit: LateFeeUnit;
    lateFeeIncrementUnit?: LateFeeUnit;
  },
  nowIso: string = new Date().toISOString()
): { ruleHistory: GroupRuleSnapshot[]; financialRuleChanged: boolean } {
  const nextMode: LateFeeMode = nextRuleInput.lateFeeMode === "progressive" ? "progressive" : "flat";
  const nextUnit: LateFeeUnit = nextRuleInput.lateFeeUnit === "day" ? "day" : "week";
  const nextIncrementUnit: LateFeeUnit =
    nextMode === "progressive" &&
    (nextRuleInput.lateFeeIncrementUnit === "day" || nextRuleInput.lateFeeIncrementUnit === "week")
      ? nextRuleInput.lateFeeIncrementUnit
      : nextUnit;

  const nextRule: Omit<GroupRuleSnapshot, "effectiveFrom"> = {
    targetAmountPerMember: Math.max(0, roundBaht(toAmount(nextRuleInput.targetAmountPerMember))),
    lateFeePerWeek: Math.max(0, roundBaht(toAmount(nextRuleInput.lateFeePerWeek))),
    lateFeeMode: nextMode,
    lateFeeIncrement:
      nextMode === "progressive"
        ? Math.max(0, roundBaht(toAmount(nextRuleInput.lateFeeIncrement)))
        : 0,
    lateFeeUnit: nextUnit,
    lateFeeIncrementUnit: nextIncrementUnit,
  };

  if (!existingGroup) {
    return {
      ruleHistory: [{ effectiveFrom: nowIso, ...nextRule }],
      financialRuleChanged: true,
    };
  }

  const prevMode: LateFeeMode = existingGroup.lateFeeMode === "progressive" ? "progressive" : "flat";
  const prevUnit: LateFeeUnit = existingGroup.lateFeeUnit === "day" ? "day" : "week";
  const prevIncrementUnit: LateFeeUnit =
    prevMode === "progressive" &&
    (existingGroup.lateFeeIncrementUnit === "day" || existingGroup.lateFeeIncrementUnit === "week")
      ? existingGroup.lateFeeIncrementUnit
      : prevUnit;

  const prevRule: Omit<GroupRuleSnapshot, "effectiveFrom"> = {
    targetAmountPerMember: Math.max(0, roundBaht(toAmount(existingGroup.targetAmountPerMember))),
    lateFeePerWeek: Math.max(0, roundBaht(toAmount(existingGroup.lateFeePerWeek ?? 0))),
    lateFeeMode: prevMode,
    lateFeeIncrement:
      prevMode === "progressive"
        ? Math.max(0, roundBaht(toAmount(existingGroup.lateFeeIncrement ?? 0)))
        : 0,
    lateFeeUnit: prevUnit,
    lateFeeIncrementUnit: prevIncrementUnit,
  };

  const financialRuleChanged =
    prevRule.targetAmountPerMember !== nextRule.targetAmountPerMember ||
    prevRule.lateFeePerWeek !== nextRule.lateFeePerWeek ||
    prevRule.lateFeeMode !== nextRule.lateFeeMode ||
    prevRule.lateFeeIncrement !== nextRule.lateFeeIncrement ||
    prevRule.lateFeeUnit !== nextRule.lateFeeUnit ||
    prevRule.lateFeeIncrementUnit !== nextRule.lateFeeIncrementUnit;

  const existingHistory = Array.isArray(existingGroup.ruleHistory) ? existingGroup.ruleHistory : [];

  if (!financialRuleChanged) {
    return {
      ruleHistory: existingHistory,
      financialRuleChanged: false,
    };
  }

  const createdMondayMs = getMondayOfDate(new Date(existingGroup.createdAt || nowIso)).getTime();
  const nowMondayMs = getMondayOfDate(new Date(nowIso)).getTime();

  // If the group is still in its first week and has no multi-week history yet, update the initial rule cleanly
  if (createdMondayMs === nowMondayMs && existingHistory.length <= 1) {
    return {
      ruleHistory: [{ effectiveFrom: existingGroup.createdAt || nowIso, ...nextRule }],
      financialRuleChanged: true,
    };
  }

  const history: GroupRuleSnapshot[] =
    existingHistory.length > 0
      ? existingHistory.map((item) => ({ ...item }))
      : [{ effectiveFrom: existingGroup.createdAt || nowIso, ...prevRule }];

  const lastEntry = history[history.length - 1];
  const lastEntryBkkDate = getBangkokDateString(lastEntry.effectiveFrom);
  const nowBkkDate = getBangkokDateString(nowIso);

  if (history.length > 1 && lastEntryBkkDate === nowBkkDate) {
    // Replace intermediate change made on the exact same Bangkok calendar day
    history[history.length - 1] = { effectiveFrom: nowIso, ...nextRule };
  } else {
    history.push({ effectiveFrom: nowIso, ...nextRule });
  }

  return {
    ruleHistory: history,
    financialRuleChanged: true,
  };
}

export function formatLateFeeRuleText(baseAmount: number, options?: LateFeeOptions): string {
  const safeBase = Math.max(0, roundBaht(toAmount(baseAmount)));
  if (safeBase <= 0) {
    return "ไม่มีค่าปรับจ่ายช้า";
  }
  const mode: LateFeeMode = options?.mode === "progressive" ? "progressive" : "flat";
  const unit: LateFeeUnit = options?.unit === "day" ? "day" : "week";
  const incrementUnit: LateFeeUnit =
    options?.incrementUnit === "day" || options?.incrementUnit === "week"
      ? options.incrementUnit
      : unit;
  const increment = Math.max(0, roundBaht(toAmount(options?.increment ?? 0)));
  const unitLabel = unit === "day" ? "วัน" : "สัปดาห์";
  const incUnitLabel = incrementUnit === "day" ? "วัน" : "สัปดาห์";
  const firstPeriodLabel = unit === "day" ? "วันแรก" : "อาทิตย์แรก";

  if (mode === "progressive") {
    const step1 = safeBase;
    const step2 = roundBaht(safeBase + increment);
    const step3 = roundBaht(safeBase + increment * 2);

    if (unit !== incrementUnit) {
      if (unit === "week" && incrementUnit === "day") {
        return `รอบแรกปรับ ฿${step1.toLocaleString("th-TH")}/สัปดาห์ หากยังไม่จ่ายคูณต่อเป็นรายวัน${increment > 0 ? ` +฿${increment.toLocaleString("th-TH")}/วัน` : ` วันละ ฿${step1.toLocaleString("th-TH")}`} (รอบแรก ฿${step1.toLocaleString("th-TH")} → วันที่ 1: ฿${step2.toLocaleString("th-TH")} → วันที่ 2: ฿${step3.toLocaleString("th-TH")})`;
      }
      return `รอบแรกปรับ ฿${step1.toLocaleString("th-TH")}/วัน หากยังไม่จ่ายคูณต่อเป็นรายสัปดาห์${increment > 0 ? ` +฿${increment.toLocaleString("th-TH")}/สัปดาห์` : ` สัปดาห์ละ ฿${step1.toLocaleString("th-TH")}`} (วันละ ฿${step1.toLocaleString("th-TH")} → อาทิตย์ถัดไป ฿${step2.toLocaleString("th-TH")} → ฿${step3.toLocaleString("th-TH")})`;
    }

    if (increment > 0) {
      return `${firstPeriodLabel}ปรับ ฿${step1.toLocaleString("th-TH")} หากยังไม่จ่ายบวกเพิ่ม${incUnitLabel}ละ +฿${increment.toLocaleString("th-TH")} (฿${step1.toLocaleString("th-TH")} → ฿${step2.toLocaleString("th-TH")} → ฿${step3.toLocaleString("th-TH")})`;
    }
  }

  return `ปรับคงที่ ฿${safeBase.toLocaleString("th-TH")}/${unitLabel}`;
}

export function toAmount(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[,฿\s]/g, "").trim();
    if (!cleaned) return 0;
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function roundBaht(value: number): number {
  const num = toAmount(value);
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export interface WeekCarryoverData {
  label: string; // "14 ก.ค. - 20 ก.ค."
  cycleLabel?: string; // "จ. 14 ก.ค. 00:00 น. - อา. 20 ก.ค. 23:59 น."
  startDate: Date;
  endDate: Date;
  rawPaid: number;          // Actual amount paid in this specific week
  carriedIn: number;        // Carried over from the previous week
  lateFee: number;          // ค่าปรับจ่ายล่าช้าสำหรับสัปดาห์นี้
  lateFeeDetail?: string;   // รายละเอียดรอบค่าปรับ เช่น รอบที่ 2 หรือ ค้าง 3 วัน
  lateFeeAccumulated: number; // ค่าปรับสะสมที่ยังค้างอยู่ในยอดหนี้
  available: number;        // rawPaid + carriedIn - lateFee
  target: number;           // targetAmountPerMember
  isPaidFully: boolean;
  deficit: number;          // If not fully paid, how much is still needed
  carriedOut: number;       // Excess carried over to the next week
}

export interface MemberCarryoverResult {
  memberId: string;
  totalPaidAllTime: number;
  currentWeekStatus: {
    isPaidFully: boolean;
    available: number;
    deficit: number;
    carriedIn: number;
    carriedOut: number;
    rawPaidThisWeek: number;
    lateFeeThisWeek: number;
    totalLateFeeInDeficit: number;
  };
  weeksHistory: WeekCarryoverData[];
}

function normalizeYear(rawYear: number): number {
  if (!Number.isFinite(rawYear)) return new Date().getUTCFullYear();
  if (rawYear >= 2400 && rawYear <= 2700) {
    return rawYear - 543;
  }
  if (rawYear >= 0 && rawYear < 100) {
    // Thai 2-digit BE years (e.g. 67, 68, 69, 70) vs 2-digit AD years (e.g. 24, 25, 26)
    return rawYear >= 43 ? 2500 + rawYear - 543 : 2000 + rawYear;
  }
  return rawYear;
}

function getBangkokDateParts(dateInput?: Date | string | number | null) {
  let d: Date;
  if (!dateInput) {
    d = new Date();
  } else if (typeof dateInput === "string" || typeof dateInput === "number") {
    d = new Date(dateInput);
  } else {
    d = new Date(dateInput.getTime());
  }

  if (isNaN(d.getTime())) {
    d = new Date();
  }

  const shifted = new Date(d.getTime() + BANGKOK_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(), // 0-indexed
    day: shifted.getUTCDate(),
    dayOfWeek: shifted.getUTCDay(), // 0 = Sun, 1 = Mon ... 6 = Sat
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

/**
 * Construct an exact UTC Date instant from a Bangkok wall-clock date/time.
 */
export function fromBangkokComponents(
  year: number,
  monthIndex: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0
): Date {
  return new Date(Date.UTC(year, monthIndex, day, hour, minute, second, ms) - BANGKOK_OFFSET_MS);
}

/**
 * Format a Date as YYYY-MM-DD in Asia/Bangkok timezone.
 */
export function getBangkokDateString(dateInput?: Date | string | number | null): string {
  const p = getBangkokDateParts(dateInput);
  const mm = String(p.month + 1).padStart(2, "0");
  const dd = String(p.day).padStart(2, "0");
  return `${p.year}-${mm}-${dd}`;
}

/**
 * Format a Date as HH:MM in Asia/Bangkok timezone.
 */
export function getBangkokTimeString(dateInput?: Date | string | number | null): string {
  const p = getBangkokDateParts(dateInput);
  const hh = String(p.hour).padStart(2, "0");
  const mi = String(p.minute).padStart(2, "0");
  return `${hh}:${mi}`;
}

/**
 * Convert any Date or date string to a Date whose UTC-shifted local representation aligns with Thailand time.
 * Kept for backwards compatibility.
 */
export function toBangkokDate(dateInput?: Date | string | number | null): Date {
  const p = getBangkokDateParts(dateInput);
  return new Date(p.year, p.month, p.day, p.hour, p.minute, p.second, 0);
}

export function getEarliestDate(groupCreatedAt: string, _transactions: Transaction[]): Date {
  let earliest = new Date(groupCreatedAt);
  if (isNaN(earliest.getTime())) {
    earliest = new Date();
  }
  return earliest;
}

/**
 * Calculate the exact UTC instant for Monday 00:00:00.000 Bangkok time
 * for the weekly cycle that contains the given date.
 * Weekly cycle: Every Monday 00:00:00 until Sunday 23:59:59.999 (Asia/Bangkok).
 */
export function getMondayOfDate(date: Date): Date {
  const p = getBangkokDateParts(date);
  const diffToMonday = p.dayOfWeek === 0 ? -6 : 1 - p.dayOfWeek;
  return fromBangkokComponents(p.year, p.month, p.day + diffToMonday, 0, 0, 0, 0);
}

/**
 * Normalize a date string (AD or BE, YYYY-MM-DD or DD/MM/YYYY) into AD YYYY-MM-DD.
 */
export function normalizeDateString(dateStr?: string): string {
  if (!dateStr || typeof dateStr !== "string") return "";
  const trimmed = dateStr.trim();
  if (!trimmed) return "";

  // 1. Match YYYY-MM-DD or YYYY/MM/DD (4-digit year first)
  const ymdMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[^\d])/);
  if (ymdMatch) {
    const year = normalizeYear(parseInt(ymdMatch[1], 10));
    const month = Math.min(12, Math.max(1, parseInt(ymdMatch[2], 10)));
    const day = Math.min(31, Math.max(1, parseInt(ymdMatch[3], 10)));
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  // 2. Match DD/MM/YYYY or DD-MM-YYYY (4-digit year last)
  const dmy4Match = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:$|[^\d])/);
  if (dmy4Match) {
    const day = Math.min(31, Math.max(1, parseInt(dmy4Match[1], 10)));
    const month = Math.min(12, Math.max(1, parseInt(dmy4Match[2], 10)));
    const year = normalizeYear(parseInt(dmy4Match[3], 10));
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  // 3. Match DD/MM/YY or DD-MM-YY (2-digit year last)
  const dmy2Match = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?:$|[^\d])/);
  if (dmy2Match) {
    const day = Math.min(31, Math.max(1, parseInt(dmy2Match[1], 10)));
    const month = Math.min(12, Math.max(1, parseInt(dmy2Match[2], 10)));
    const year = normalizeYear(parseInt(dmy2Match[3], 10));
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  return "";
}

/**
 * Parse transaction date and time into an exact UTC Date instant interpreted in Asia/Bangkok time.
 */
export function parseTxDateTime(tx: Transaction): Date {
  if (tx.date) {
    const normalized = normalizeDateString(tx.date);
    if (normalized) {
      const parts = normalized.split("-").map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
        const year = parts[0];
        const month = parts[1] - 1;
        const day = parts[2];
        let hour = 12;
        let minute = 0;
        let second = 0;
        if (tx.time) {
          const cleanTime = tx.time.replace(/\s*(น\.|am|pm)\s*/gi, "").trim();
          const timeParts = cleanTime.split(":").map(Number);
          if (!isNaN(timeParts[0])) hour = Math.min(23, Math.max(0, timeParts[0]));
          if (!isNaN(timeParts[1])) minute = Math.min(59, Math.max(0, timeParts[1]));
          if (timeParts.length > 2 && !isNaN(timeParts[2])) second = Math.min(59, Math.max(0, timeParts[2]));
        }
        return fromBangkokComponents(year, month, day, hour, minute, second, 0);
      }
    }

    // Check if tx.date is a full ISO string
    const direct = new Date(tx.date);
    if (!isNaN(direct.getTime())) {
      return direct;
    }
  }

  if (tx.createdAt) {
    const created = new Date(tx.createdAt);
    if (!isNaN(created.getTime())) {
      return created;
    }
  }

  return new Date();
}

export function formatThaiShortDate(d: Date): string {
  return d.toLocaleDateString("th-TH", {
    timeZone: "Asia/Bangkok",
    day: "numeric",
    month: "short",
  });
}

export function generateWeeks(
  groupCreatedAt: string,
  transactions: Transaction[],
  nowMs?: number
): { label: string; cycleLabel: string; startDate: Date; endDate: Date }[] {
  const earliestDate = getEarliestDate(groupCreatedAt, transactions);
  let startMonday = getMondayOfDate(earliestDate);
  const currentMonday = getMondayOfDate(nowMs !== undefined ? new Date(nowMs) : new Date());

  // Cap: If group creation date is in the future, cap startMonday to currentMonday
  if (startMonday.getTime() > currentMonday.getTime()) {
    startMonday = new Date(currentMonday.getTime());
  }

  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

  // Sanity cap: Do not allow generating more than 520 weeks (10 years) into the past
  const maxWeeksAgo = new Date(currentMonday.getTime() - 520 * WEEK_MS);
  if (startMonday.getTime() < maxWeeksAgo.getTime()) {
    startMonday = maxWeeksAgo;
  }

  const weeks: { label: string; cycleLabel: string; startDate: Date; endDate: Date }[] = [];
  let iterMs = startMonday.getTime();
  const currentMondayMs = currentMonday.getTime();

  // Generate weeks up to current week (Cut-off: Every Monday at 00:00:00 Bangkok time)
  while (iterMs <= currentMondayMs) {
    const startOfWeek = new Date(iterMs); // Monday 00:00:00.000 Bangkok
    const endOfWeek = new Date(iterMs + WEEK_MS - 1); // Sunday 23:59:59.999 Bangkok
    const endSunday = new Date(iterMs + 6 * 24 * 60 * 60 * 1000 + 12 * 60 * 60 * 1000);

    const startFormatted = formatThaiShortDate(startOfWeek);
    const endFormatted = formatThaiShortDate(endSunday);

    const label = `${startFormatted} - ${endFormatted}`;
    const cycleLabel = `จ. ${startFormatted} 00:00 น. - อา. ${endFormatted} 23:59 น.`;

    weeks.push({
      label,
      cycleLabel,
      startDate: startOfWeek,
      endDate: endOfWeek,
    });

    iterMs += WEEK_MS;
  }

  // Fallback: make sure we have at least the current week
  if (weeks.length === 0) {
    const startOfWeek = new Date(currentMondayMs);
    const endOfWeek = new Date(currentMondayMs + WEEK_MS - 1);
    const endSunday = new Date(currentMondayMs + 6 * 24 * 60 * 60 * 1000 + 12 * 60 * 60 * 1000);

    const startFormatted = formatThaiShortDate(startOfWeek);
    const endFormatted = formatThaiShortDate(endSunday);

    weeks.push({
      label: `${startFormatted} - ${endFormatted}`,
      cycleLabel: `จ. ${startFormatted} 00:00 น. - อา. ${endFormatted} 23:59 น.`,
      startDate: startOfWeek,
      endDate: endOfWeek,
    });
  }

  return weeks;
}

export function calculateMemberCarryover(
  memberId: string,
  transactions: Transaction[],
  targetAmount: number,
  groupCreatedAt: string,
  lateFeePerWeek: number = 0,
  initialCarryover: number = 0,
  customLateFee?: number,
  lateFeeOptions?: LateFeeOptions
): MemberCarryoverResult {
  const safeTarget = Math.max(0, roundBaht(toAmount(targetAmount)));
  const safeGroupLateFee = Math.max(0, roundBaht(toAmount(lateFeePerWeek)));
  const safeInitialCarryover = roundBaht(toAmount(initialCarryover));

  const feeMode: LateFeeMode = lateFeeOptions?.mode === "progressive" ? "progressive" : "flat";
  const feeUnit: LateFeeUnit = lateFeeOptions?.unit === "day" ? "day" : "week";
  const feeIncrementUnit: LateFeeUnit =
    lateFeeOptions?.incrementUnit === "day" || lateFeeOptions?.incrementUnit === "week"
      ? lateFeeOptions.incrementUnit
      : feeUnit;
  const feeIncrement =
    feeMode === "progressive" ? Math.max(0, roundBaht(toAmount(lateFeeOptions?.increment ?? 0))) : 0;
  const effectiveNowMs = lateFeeOptions?.nowMs ?? Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;

  let effectiveFromMs: number | null = null;
  let effectiveFromWeekStartMs: number | null = null;
  let effectiveFromDayStartMs: number | null = null;
  if (lateFeeOptions?.effectiveFrom) {
    const parsedEff = new Date(lateFeeOptions.effectiveFrom);
    if (!isNaN(parsedEff.getTime())) {
      effectiveFromMs = parsedEff.getTime();
      effectiveFromWeekStartMs = getMondayOfDate(parsedEff).getTime();
      const effParts = getBangkokDateParts(parsedEff);
      effectiveFromDayStartMs = fromBangkokComponents(effParts.year, effParts.month, effParts.day, 0, 0, 0, 0).getTime();
    }
  }

  // Parse ruleHistory snapshots sorted chronologically (oldest -> newest)
  const parsedRuleSnapshots = Array.isArray(lateFeeOptions?.ruleHistory)
    ? lateFeeOptions.ruleHistory
        .map((snap, idx) => {
          const parsedDate = new Date(snap.effectiveFrom);
          if (isNaN(parsedDate.getTime())) return null;
          const parts = getBangkokDateParts(parsedDate);
          const snapUnit: LateFeeUnit = snap.lateFeeUnit === "day" ? "day" : "week";
          const snapIncrementUnit: LateFeeUnit =
            snap.lateFeeIncrementUnit === "day" || snap.lateFeeIncrementUnit === "week"
              ? snap.lateFeeIncrementUnit
              : snapUnit;
          return {
            epochId: idx,
            effectiveFromMs: parsedDate.getTime(),
            weekStartMs: getMondayOfDate(parsedDate).getTime(),
            dayStartMs: fromBangkokComponents(parts.year, parts.month, parts.day, 0, 0, 0, 0).getTime(),
            targetAmountPerMember: Math.max(0, roundBaht(toAmount(snap.targetAmountPerMember))),
            lateFeePerWeek: Math.max(0, roundBaht(toAmount(snap.lateFeePerWeek))),
            lateFeeMode: (snap.lateFeeMode === "progressive" ? "progressive" : "flat") as LateFeeMode,
            lateFeeIncrement:
              snap.lateFeeMode === "progressive"
                ? Math.max(0, roundBaht(toAmount(snap.lateFeeIncrement ?? 0)))
                : 0,
            lateFeeUnit: snapUnit,
            lateFeeIncrementUnit: snapIncrementUnit,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => a.effectiveFromMs - b.effectiveFromMs)
        .map((snap, sortedIdx) => ({ ...snap, epochId: sortedIdx }))
    : [];

  const memberTxs = transactions.filter((t) => t.memberId === memberId);
  const totalPaidAllTime = roundBaht(memberTxs.reduce((sum, t) => sum + toAmount(t.amount), 0));

  const weekSpecs = generateWeeks(groupCreatedAt, transactions, effectiveNowMs);
  const weeksHistory: WeekCarryoverData[] = [];

  let currentCarryOver = safeInitialCarryover;
  let runningUnpaidLateFees = 0;
  let consecutiveOverdueSteps = 0;
  let overdueWeeksCount = 0;
  let activeEpochId: number | null = null;

  const hasCustomLateFee =
    customLateFee !== undefined &&
    customLateFee !== null &&
    String(customLateFee).trim() !== "" &&
    Number.isFinite(toAmount(customLateFee));

  const effectiveCustomLateFee = hasCustomLateFee
    ? Math.max(0, roundBaht(toAmount(customLateFee)))
    : null;

  type ParsedRuleSnap = (typeof parsedRuleSnapshots)[number];

  const getEffectiveUnitForRound = (snap: Pick<ParsedRuleSnap, "lateFeeMode" | "lateFeeUnit" | "lateFeeIncrementUnit">, roundCount: number): LateFeeUnit => {
    if (snap.lateFeeMode !== "progressive") return snap.lateFeeUnit;
    return roundCount <= 1 ? snap.lateFeeUnit : snap.lateFeeIncrementUnit;
  };

  weekSpecs.forEach((spec, weekIdx) => {
    const isFirstWeek = weekIdx === 0;
    const isLastWeek = weekIdx === weekSpecs.length - 1;

    const startMs = spec.startDate.getTime();
    const endMs = spec.endDate.getTime();

    // Determine target & rule snapshots for this week without retroactive late-fee bumps
    let weekTarget = safeTarget;
    let monSnap: ParsedRuleSnap | null = null;
    let weekLatestSnap: ParsedRuleSnap | null = null;
    let midWeekSnaps: ParsedRuleSnap[] = [];

    if (parsedRuleSnapshots.length > 0) {
      for (const snap of parsedRuleSnapshots) {
        if (snap.effectiveFromMs <= startMs) {
          monSnap = snap;
        }
        if (snap.weekStartMs <= startMs) {
          weekLatestSnap = snap;
        }
        if (snap.effectiveFromMs > startMs && snap.effectiveFromMs <= endMs) {
          midWeekSnaps.push(snap);
        }
      }
      if (!monSnap) {
        monSnap = parsedRuleSnapshots[0];
      }
      if (!weekLatestSnap) {
        weekLatestSnap = parsedRuleSnapshots[0];
      }
      weekTarget = weekLatestSnap.targetAmountPerMember;
    }

    // Partition ALL member transactions uniquely so sum(rawPaid) === totalPaidAllTime
    const txsInWeekWithTime = memberTxs
      .map((tx) => ({ tx, txMs: parseTxDateTime(tx).getTime() }))
      .filter(({ txMs }) => {
        if (isFirstWeek && isLastWeek) {
          return true;
        }
        if (isFirstWeek) {
          return txMs <= endMs;
        }
        if (isLastWeek) {
          return txMs >= startMs;
        }
        return txMs >= startMs && txMs <= endMs;
      });

    const rawPaid = roundBaht(txsInWeekWithTime.reduce((sum, item) => sum + toAmount(item.tx.amount), 0));

    // ค่าปรับอัตโนมัติทุกวันจันทร์ 00:00 น. (เมื่อขึ้นสัปดาห์ใหม่แล้วยังมียอดค้างยกมาจากสัปดาห์ก่อน)
    const hasOverdueFromPreviousWeek = !isFirstWeek && currentCarryOver < 0;

    let lateFee = 0;
    let lateFeeDetail: string | undefined;

    if (hasOverdueFromPreviousWeek) {
      if (monSnap && parsedRuleSnapshots.length > 0) {
        // Sync progressive epoch at start of week: a newly entered rule always starts cleanly at Round 1
        if (activeEpochId !== null && monSnap.epochId !== activeEpochId) {
          overdueWeeksCount = 0;
          consecutiveOverdueSteps = 0;
        }
        activeEpochId = monSnap.epochId;

        const nextRoundAtMonday = overdueWeeksCount + 1;
        const monUnit = getEffectiveUnitForRound(monSnap, nextRoundAtMonday);
        const monBaseFee =
          effectiveCustomLateFee !== null ? effectiveCustomLateFee : monSnap.lateFeePerWeek;

        const hasAnyDailyRuleInWeek =
          (monUnit === "day" && monBaseFee > 0) ||
          midWeekSnaps.some((s) => {
            const sBase = effectiveCustomLateFee !== null ? effectiveCustomLateFee : s.lateFeePerWeek;
            return s.lateFeeUnit === "day" && sBase > 0;
          });

        if (!hasAnyDailyRuleInWeek) {
          // Pure weekly billing for this week (using monSnap so mid-week changes never bump Monday retroactively)
          overdueWeeksCount += 1;
          const isRoundOne = overdueWeeksCount === 1;
          if (monBaseFee > 0) {
            if (monSnap.lateFeeMode === "progressive") {
              consecutiveOverdueSteps += 1;
              lateFee = roundBaht(monBaseFee + (consecutiveOverdueSteps - 1) * monSnap.lateFeeIncrement);
              if (isRoundOne && monSnap.lateFeeIncrementUnit === "day") {
                lateFeeDetail = `รอบแรก (รายสัปดาห์ ฿${lateFee.toLocaleString("th-TH")})`;
              } else if (monSnap.lateFeeIncrement > 0) {
                lateFeeDetail = `ค้างต่อเนื่องสัปดาห์ที่ ${consecutiveOverdueSteps}`;
              }
            } else {
              consecutiveOverdueSteps = 0;
              lateFee = monBaseFee;
            }
          } else {
            consecutiveOverdueSteps = 0;
          }

          // If a rule change occurred mid-week (e.g. weekly 20 -> weekly 50), prepare next week as Round 1 of the new rule
          if (weekLatestSnap && weekLatestSnap.epochId !== activeEpochId) {
            activeEpochId = weekLatestSnap.epochId;
            overdueWeeksCount = 0;
            consecutiveOverdueSteps = 0;
          }
        } else {
          // Daily or mixed mid-week transition: process strictly day-by-day forward from effectiveFrom without retroactivity
          const currentDayIdx = isLastWeek
            ? Math.min(6, Math.max(0, Math.floor((effectiveNowMs - startMs) / DAY_MS)))
            : 6;

          const getSnapForDay = (dayIdx: number): ParsedRuleSnap => {
            const dayStart = startMs + dayIdx * DAY_MS;
            let chosen = monSnap!;
            for (const s of midWeekSnaps) {
              // Strictly forward-only: a rule saved on day C only applies to days strictly AFTER day C (dayStart > s.dayStartMs)
              if (s.dayStartMs < dayStart) {
                chosen = s;
              }
            }
            return chosen;
          };

          // If Monday started under a weekly rule (monUnit === "week"), lock in Monday's weekly charge first
          let mondayLockedWeeklyEpoch: number | null = null;
          if (monUnit === "week") {
            overdueWeeksCount += 1;
            mondayLockedWeeklyEpoch = monSnap.epochId;
            if (monBaseFee > 0) {
              if (monSnap.lateFeeMode === "progressive") {
                consecutiveOverdueSteps += 1;
                lateFee = roundBaht(monBaseFee + (consecutiveOverdueSteps - 1) * monSnap.lateFeeIncrement);
              } else {
                consecutiveOverdueSteps = 0;
                lateFee = monBaseFee;
              }
            }
          } else {
            overdueWeeksCount += 1;
          }

          let daysCharged = 0;
          let firstDailyFine: number | null = null;
          let lastDailyFine: number | null = null;
          let anyDayEscalated = false;

          for (let dayIdx = 0; dayIdx <= currentDayIdx; dayIdx++) {
            const daySnap = getSnapForDay(dayIdx);

            // Detect mid-week rule switch on a strictly subsequent day (dayIdx > changeDayIdx)
            if (daySnap.epochId !== activeEpochId) {
              activeEpochId = daySnap.epochId;
              consecutiveOverdueSteps = 0;
              mondayLockedWeeklyEpoch = null;
              // If the new rule's Round 1 is daily, start Round 1 today; if weekly, wait for next Monday (Round 1 = 0 so next Monday becomes 1)
              overdueWeeksCount = daySnap.lateFeeUnit === "day" ? 1 : 0;
            }

            if (mondayLockedWeeklyEpoch === daySnap.epochId) {
              // Already billed once at Monday 00:00 under this weekly snapshot; check early payoff before future days
              const dayEndMs = Math.min(endMs, startMs + (dayIdx + 1) * DAY_MS - 1);
              const paidUpToDay = roundBaht(
                txsInWeekWithTime
                  .filter(({ txMs }) => txMs <= dayEndMs)
                  .reduce((sum, item) => sum + toAmount(item.tx.amount), 0)
              );
              if (roundBaht(paidUpToDay + currentCarryOver - lateFee) >= weekTarget) {
                break;
              }
              continue;
            }

            const dayActiveUnit = getEffectiveUnitForRound(daySnap, Math.max(1, overdueWeeksCount));
            const dayBaseFee =
              effectiveCustomLateFee !== null ? effectiveCustomLateFee : daySnap.lateFeePerWeek;

            if (overdueWeeksCount >= 1 && dayActiveUnit === "day" && dayBaseFee > 0) {
              const escalateDaily =
                daySnap.lateFeeMode === "progressive" && daySnap.lateFeeIncrementUnit === "day";

              if (escalateDaily) {
                consecutiveOverdueSteps += 1;
                anyDayEscalated = anyDayEscalated || daySnap.lateFeeIncrement > 0;
              } else {
                consecutiveOverdueSteps = Math.max(1, consecutiveOverdueSteps);
              }

              const stepFine = escalateDaily
                ? roundBaht(dayBaseFee + (consecutiveOverdueSteps - 1) * daySnap.lateFeeIncrement)
                : dayBaseFee;

              if (firstDailyFine === null) firstDailyFine = stepFine;
              lastDailyFine = stepFine;
              lateFee = roundBaht(lateFee + stepFine);
              daysCharged += 1;
            }

            const dayEndMs = Math.min(endMs, startMs + (dayIdx + 1) * DAY_MS - 1);
            const paidUpToDay = roundBaht(
              txsInWeekWithTime
                .filter(({ txMs }) => txMs <= dayEndMs)
                .reduce((sum, item) => sum + toAmount(item.tx.amount), 0)
            );

            if (roundBaht(paidUpToDay + currentCarryOver - lateFee) >= weekTarget) {
              break;
            }
          }

          if (daysCharged > 0 && firstDailyFine !== null && lastDailyFine !== null) {
            if (anyDayEscalated && firstDailyFine !== lastDailyFine) {
              lateFeeDetail = `เลยกำหนด ${daysCharged} วัน (วันละ ฿${firstDailyFine.toLocaleString("th-TH")} → ฿${lastDailyFine.toLocaleString("th-TH")})`;
            } else {
              lateFeeDetail = `${overdueWeeksCount === 1 && weekLatestSnap?.lateFeeMode === "progressive" ? "รอบแรกเลยกำหนด" : "เลยกำหนด"} ${daysCharged} วัน (วันละ ฿${firstDailyFine.toLocaleString("th-TH")})`;
            }
          }

          // If another mid-week switch happened on the very last day of the week (Sunday), reset epoch for next week
          if (weekLatestSnap && weekLatestSnap.epochId !== activeEpochId) {
            activeEpochId = weekLatestSnap.epochId;
            overdueWeeksCount = 0;
            consecutiveOverdueSteps = 0;
          }
        }
      } else {
        // Legacy fallback when group has no ruleHistory array
        const weekBaseLateFee = effectiveCustomLateFee !== null ? effectiveCustomLateFee : safeGroupLateFee;
        if (weekBaseLateFee > 0) {
          const isBeforeEffectiveRule =
            effectiveFromWeekStartMs !== null && startMs < effectiveFromWeekStartMs;
          const isMidWeekTransition =
            effectiveFromMs !== null &&
            effectiveFromWeekStartMs === startMs &&
            effectiveFromMs > startMs;

          if (isBeforeEffectiveRule) {
            lateFee = weekBaseLateFee;
          } else {
            overdueWeeksCount += 1;
            const isRoundOne = overdueWeeksCount === 1;
            const activePeriodUnitForWeek: LateFeeUnit =
              feeMode === "progressive"
                ? isRoundOne
                  ? feeUnit
                  : feeIncrementUnit
                : feeUnit;

            if (activePeriodUnitForWeek === "day") {
              const startDayIdx =
                effectiveFromDayStartMs !== null && startMs === effectiveFromWeekStartMs
                  ? Math.min(7, Math.floor((effectiveFromDayStartMs - startMs) / DAY_MS) + (isMidWeekTransition ? 1 : 0))
                  : 0;
              const currentDayIdx = isLastWeek
                ? Math.min(6, Math.max(0, Math.floor((effectiveNowMs - startMs) / DAY_MS)))
                : 6;

              let daysCharged = 0;
              if (feeMode !== "progressive") consecutiveOverdueSteps = 0;
              const escalatePerDay = feeMode === "progressive" && feeIncrementUnit === "day";
              const firstStepInWeek = escalatePerDay ? consecutiveOverdueSteps + 1 : 1;

              for (let dayIdx = startDayIdx; dayIdx <= currentDayIdx; dayIdx++) {
                if (escalatePerDay) consecutiveOverdueSteps += 1;
                const stepFine = escalatePerDay
                  ? roundBaht(weekBaseLateFee + (consecutiveOverdueSteps - 1) * feeIncrement)
                  : weekBaseLateFee;
                lateFee = roundBaht(lateFee + stepFine);
                daysCharged += 1;

                const dayEndMs = Math.min(endMs, startMs + (dayIdx + 1) * DAY_MS - 1);
                const paidUpToDay = roundBaht(
                  txsInWeekWithTime
                    .filter(({ txMs }) => txMs <= dayEndMs)
                    .reduce((sum, item) => sum + toAmount(item.tx.amount), 0)
                );
                if (roundBaht(paidUpToDay + currentCarryOver - lateFee) >= weekTarget) break;
              }
              if (feeMode === "progressive" && !escalatePerDay && daysCharged > 0) {
                consecutiveOverdueSteps = Math.max(1, consecutiveOverdueSteps);
              } else if (daysCharged === 0) {
                overdueWeeksCount = Math.max(0, overdueWeeksCount - 1);
              }
              if (daysCharged > 0) {
                if (escalatePerDay && feeIncrement > 0) {
                  const f1 = roundBaht(weekBaseLateFee + (firstStepInWeek - 1) * feeIncrement);
                  const fN = roundBaht(weekBaseLateFee + (consecutiveOverdueSteps - 1) * feeIncrement);
                  lateFeeDetail =
                    daysCharged === 1
                      ? `เลยกำหนด 1 วัน (฿${f1.toLocaleString("th-TH")})`
                      : `เลยกำหนด ${daysCharged} วัน (วันละ ฿${f1.toLocaleString("th-TH")} → ฿${fN.toLocaleString("th-TH")})`;
                } else {
                  lateFeeDetail = `${isRoundOne && feeMode === "progressive" ? "รอบแรกเลยกำหนด" : "เลยกำหนด"} ${daysCharged} วัน (วันละ ฿${weekBaseLateFee.toLocaleString("th-TH")})`;
                }
              }
            } else if (!isMidWeekTransition) {
              if (feeMode === "progressive") {
                consecutiveOverdueSteps += 1;
                lateFee = roundBaht(weekBaseLateFee + (consecutiveOverdueSteps - 1) * feeIncrement);
                if (isRoundOne && feeIncrementUnit === "day") {
                  lateFeeDetail = `รอบแรก (รายสัปดาห์ ฿${lateFee.toLocaleString("th-TH")})`;
                } else if (feeIncrement > 0) {
                  lateFeeDetail = `ค้างต่อเนื่องสัปดาห์ที่ ${consecutiveOverdueSteps}`;
                }
              } else {
                consecutiveOverdueSteps = 0;
                lateFee = weekBaseLateFee;
              }
            } else {
              // Weekly rule changed mid-week: do not retroactively penalize current week
              overdueWeeksCount = Math.max(0, overdueWeeksCount - 1);
            }
          }
        }
      }
    } else {
      consecutiveOverdueSteps = 0;
      overdueWeeksCount = 0;
      if (weekLatestSnap) {
        activeEpochId = weekLatestSnap.epochId;
      }
    }

    runningUnpaidLateFees = roundBaht(runningUnpaidLateFees + lateFee);

    // ยอดเงินที่มีในสัปดาห์นี้ = ยอดโอนสัปดาห์นี้ + ยอดยกมา (ติดลบคือหนี้) - ค่าปรับสัปดาห์นี้
    const available = roundBaht(rawPaid + currentCarryOver - lateFee);

    let isPaidFully = false;
    let deficit = 0;
    let carriedOut = 0;
    let lateFeeAccumulated = 0;

    if (available >= weekTarget) {
      isPaidFully = true;
      // หากจ่ายครบถ้วน (ครอบคลุมทั้งเป้าหมาย ยอดค้าง และค่าปรับ) ยอดส่วนเกินจะถูกทบเป็นยอดบวก (+)
      carriedOut = roundBaht(available - weekTarget);
      deficit = 0;
      runningUnpaidLateFees = 0;
      lateFeeAccumulated = 0;
      consecutiveOverdueSteps = 0;
      overdueWeeksCount = 0;
    } else {
      isPaidFully = false;
      carriedOut = roundBaht(available - weekTarget);
      deficit = roundBaht(weekTarget - available);
      lateFeeAccumulated = roundBaht(Math.min(deficit, runningUnpaidLateFees));
    }

    weeksHistory.push({
      label: spec.label,
      cycleLabel: spec.cycleLabel,
      startDate: spec.startDate,
      endDate: spec.endDate,
      rawPaid,
      carriedIn: currentCarryOver,
      lateFee,
      lateFeeDetail,
      lateFeeAccumulated,
      available,
      target: weekTarget,
      isPaidFully,
      deficit,
      carriedOut,
    });

    currentCarryOver = carriedOut;
  });

  const currentWeekIdx = weeksHistory.length - 1;
  const currentWeek = weeksHistory[currentWeekIdx];

  return {
    memberId,
    totalPaidAllTime,
    currentWeekStatus: {
      isPaidFully: currentWeek?.isPaidFully ?? false,
      available: currentWeek?.available ?? 0,
      deficit: currentWeek?.deficit ?? 0,
      carriedIn: currentWeek?.carriedIn ?? 0,
      carriedOut: currentWeek?.carriedOut ?? 0,
      rawPaidThisWeek: currentWeek?.rawPaid ?? 0,
      lateFeeThisWeek: currentWeek?.lateFee ?? 0,
      totalLateFeeInDeficit: currentWeek?.lateFeeAccumulated ?? 0,
    },
    weeksHistory,
  };
}
