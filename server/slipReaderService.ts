import os from "os";
import path from "path";
import Jimp from "jimp";
import jsQR from "jsqr";
import Tesseract from "tesseract.js";
import { getBangkokDateString, getBangkokTimeString, normalizeDateString, roundBaht } from "../src/lib/carryover";

const JimpLib: typeof Jimp = (Jimp as any).default || Jimp;
const jsQRFn: typeof jsQR = (jsQR as any).default || jsQR;

// แปลงเลขไทยเป็นเลขอารบิก
export const thaiToArabic = (s: string): string =>
  s.replace(/[๐-๙]/g, (d) => String("๐๑๒๓๔๕๖๗๘๙".indexOf(d)));

const THAI_MONTH_MAP: Record<string, string> = {
  "ม.ค.": "01",
  "มค": "01",
  "มกราคม": "01",
  "ก.พ.": "02",
  "กพ": "02",
  "กุมภาพันธ์": "02",
  "มี.ค.": "03",
  "มีค": "03",
  "มีนาคม": "03",
  "เม.ย.": "04",
  "เมย": "04",
  "เมษายน": "04",
  "พ.ค.": "05",
  "พค": "05",
  "พฤษภาคม": "05",
  "มิ.ย.": "06",
  "มิย": "06",
  "มิถุนายน": "06",
  "ก.ค.": "07",
  "กค": "07",
  "กรกฎาคม": "07",
  "ส.ค.": "08",
  "สค": "08",
  "สิงหาคม": "08",
  "ก.ย.": "09",
  "กย": "09",
  "กันยายน": "09",
  "ต.ค.": "10",
  "ตค": "10",
  "ตุลาคม": "10",
  "พ.ย.": "11",
  "พย": "11",
  "พฤศจิกายน": "11",
  "ธ.ค.": "12",
  "ธค": "12",
  "ธันวาคม": "12",
};

const ENG_MONTH_MAP: Record<string, string> = {
  jan: "01", january: "01",
  feb: "02", february: "02",
  mar: "03", march: "03",
  apr: "04", april: "04",
  may: "05",
  jun: "06", june: "06",
  jul: "07", july: "07",
  aug: "08", august: "08",
  sep: "09", sept: "09", september: "09",
  oct: "10", october: "10",
  nov: "11", november: "11",
  dec: "12", december: "12",
};

const THAI_BANK_CODE_MAP: Record<string, string> = {
  "002": "BBL",
  "004": "KBank",
  "006": "KTB",
  "011": "TTB",
  "014": "SCB",
  "017": "Citibank",
  "020": "SCBT",
  "022": "CIMB",
  "024": "UOB",
  "025": "Krungsri",
  "030": "GSB",
  "033": "GHB",
  "034": "BAAC",
  "066": "ISBT",
  "067": "TISCO",
  "069": "KKP",
  "070": "ICBC",
  "071": "TCRB",
  "073": "LHB",
};

export interface MiniQrMeta {
  bankCode: string | null;
  bankName: string | null;
  ref: string | null;
  countryCode: string | null;
}

export interface ParsedSlipScriptResult {
  amount: number | null;
  ref: string | null;
  date: string | null; // Raw Thai/slip date label e.g. "29 พ.ย. 69"
  dateISO: string | null; // Normalized YYYY-MM-DD
  time: string | null; // HH:MM
  bank: string | null;
  senderName: string | null;
  isSuccess: boolean;
}

export interface SlipQrOcrOutput extends ParsedSlipScriptResult {
  qrPayload: string | null;
  qrMeta: MiniQrMeta;
  confidence: number;
  rawText: string;
}

function parseTlvMap(payload: string): Record<string, string> {
  const tags: Record<string, string> = {};
  let i = 0;
  while (i + 4 <= payload.length) {
    const tag = payload.slice(i, i + 2);
    const lenStr = payload.slice(i + 2, i + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) break;
    const len = parseInt(lenStr, 10);
    const valStart = i + 4;
    const valEnd = valStart + len;
    if (valEnd > payload.length) break;
    tags[tag] = payload.slice(valStart, valEnd);
    i = valEnd;
  }
  return tags;
}

/**
 * Decode Bank of Thailand / Thai PromptPay Slip MiniQR TLV metadata
 */
export function parseMiniQrMeta(qrPayload: string | null): MiniQrMeta {
  const empty: MiniQrMeta = { bankCode: null, bankName: null, ref: null, countryCode: null };
  if (!qrPayload || typeof qrPayload !== "string") return empty;
  try {
    const top = parseTlvMap(qrPayload.trim());
    const tag00 = top["00"];
    const countryCode = top["51"] || top["58"] || null;
    if (!tag00) return { ...empty, countryCode };

    const sub = parseTlvMap(tag00);
    const bankCode = sub["01"] ? sub["01"].trim() : null;
    const bankName = bankCode ? THAI_BANK_CODE_MAP[bankCode] || null : null;
    const ref = sub["02"] ? sub["02"].trim() : null;
    return { bankCode, bankName, ref, countryCode };
  } catch {
    return empty;
  }
}

function convertSlipYearToAD(rawYearStr: string): number | null {
  const y = parseInt(rawYearStr, 10);
  if (!Number.isFinite(y)) return null;
  if (y >= 2400 && y <= 2700) return y - 543;
  if (y >= 1900 && y <= 2200) return y;
  if (y >= 0 && y < 100) {
    return y >= 43 ? 2500 + y - 543 : 2000 + y;
  }
  return null;
}

export function parseSlipDateToISO(rawDate: string | null): string | null {
  if (!rawDate) return null;
  const cleaned = thaiToArabic(rawDate).replace(/[,\s]+/g, " ").trim();

  // Check Thai month formats e.g. "29 พ.ย. 69" or "29 พ.ย. 2569"
  const thaiMatch = cleaned.match(/^(\d{1,2})\s*([ก-๙.]{2,15})\s*(\d{2,4})$/);
  if (thaiMatch) {
    const day = parseInt(thaiMatch[1], 10);
    const rawMonth = thaiMatch[2].trim();
    const rawMonthNoDots = rawMonth.replace(/\./g, "");
    const monthStr =
      THAI_MONTH_MAP[rawMonth] ||
      THAI_MONTH_MAP[rawMonthNoDots] ||
      Object.entries(THAI_MONTH_MAP).find(([k]) => rawMonth.startsWith(k.replace(/\./g, "")))?.[1];
    const yearAD = convertSlipYearToAD(thaiMatch[3]);
    if (monthStr && yearAD && day >= 1 && day <= 31) {
      return `${yearAD}-${monthStr}-${String(day).padStart(2, "0")}`;
    }
  }

  // Check English month formats e.g. "29 Nov 2026" or "29 Nov 69"
  const engMatch = cleaned.match(/^(\d{1,2})\s*([A-Za-z]{3,9})\.?\s*(\d{2,4})$/);
  if (engMatch) {
    const day = parseInt(engMatch[1], 10);
    const monthStr = ENG_MONTH_MAP[engMatch[2].toLowerCase()];
    const yearAD = convertSlipYearToAD(engMatch[3]);
    if (monthStr && yearAD && day >= 1 && day <= 31) {
      return `${yearAD}-${monthStr}-${String(day).padStart(2, "0")}`;
    }
  }

  return normalizeDateString(cleaned) || null;
}

function detectBankFromText(text: string): string | null {
  const lower = text.toLowerCase();
  if (/k\+|kplus|k-plus|กสิกร|kasikorn|kbank/i.test(lower)) return "KBank";
  if (/scb|ไทยพาณิชย์|แม่มณี|siam commercial/i.test(lower)) return "SCB";
  if (/ktb|กรุงไทย|krungthai/i.test(lower)) return "KTB";
  if (/bbl|กรุงเทพ|bangkok bank|บัวหลวง/i.test(lower)) return "BBL";
  if (/bay|krungsri|กรุงศรี|kma/i.test(lower)) return "Krungsri";
  if (/ttb|ทีทีบี|ทหารไทย|ธนชาต|thanachart/i.test(lower)) return "TTB";
  if (/gsb|ออมสิน|mymo/i.test(lower)) return "GSB";
  if (/uob|ยูโอบี/i.test(lower)) return "UOB";
  if (/kkp|เกียรตินาคิน/i.test(lower)) return "KKP";
  if (/cimb|ซีไอเอ็มบี/i.test(lower)) return "CIMB";
  if (/baac|ธ\.ก\.ส|ธกส/i.test(lower)) return "BAAC";
  if (/ghb|อาคารสงเคราะห์|ธอส/i.test(lower)) return "GHB";
  if (/truemoney|ทรูมันนี่/i.test(lower)) return "TrueMoney";
  if (/promptpay|พร้อมเพย์/i.test(lower)) return "PromptPay";
  return null;
}

function cleanPersonName(raw: string): string {
  return raw
    .replace(/^(?:จาก|ผู้โอน|บัญชีผู้โอน|โอนโดย|From|Snd)\s*[:：]?\s*/i, "")
    .replace(/^(?:นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|MR\.|MRS\.|MS\.)\s*/i, "")
    .replace(/\b[xX*]{2,}[-xX*\d\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSenderNameFromText(rawText: string): string | null {
  const lines = thaiToArabic(rawText)
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  if (lines.length === 0) return null;

  const isNoiseLine = (line: string) =>
    /ค่าธรรมเนียม|จำนวน|ยอดโอน|เลขที่|รหัสอ้างอิง|บันทึก|โอนเงินสำเร็จ|ทำรายการสำเร็จ|บาท|THB|PromptPay|พร้อมเพย์|xxx|^\d[\d.,:\-/ ]*$/i.test(
      line
    );

  // 1. Explicit label ("จาก", "ผู้โอน", "From")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inlineMatch = line.match(/^(?:จาก|ผู้โอน|บัญชีผู้โอน|โอนโดย|From)\s*[:：]?\s*(.+)$/i);
    if (inlineMatch && inlineMatch[1]) {
      const candidate = cleanPersonName(inlineMatch[1]);
      if (candidate.length >= 2 && !isNoiseLine(candidate)) {
        return candidate;
      }
    }
    if (/^(?:จาก|ผู้โอน|บัญชีผู้โอน|โอนโดย|From)\s*[:：]?$/i.test(line) && lines[i + 1]) {
      const candidate = cleanPersonName(lines[i + 1]);
      if (candidate.length >= 2 && !isNoiseLine(candidate)) {
        return candidate;
      }
    }
  }

  // 2. First honorific name line appearing in the slip (first match = sender, second match = recipient)
  const honorificRegex = /^(?:นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|MR\.?|MRS\.?|MS\.?)\s+[ก-๙A-Za-z]{2,}/i;
  for (const line of lines) {
    if (honorificRegex.test(line)) {
      const candidate = cleanPersonName(line);
      if (candidate.length >= 2 && !isNoiseLine(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

/**
 * Parse OCR text using the user's exact extraction patterns + Thai date/bank/sender normalization
 */
export function parseSlipText(raw: string, qrPayload: string | null = null): ParsedSlipScriptResult {
  const normalizedRaw = thaiToArabic(raw);
  const text = normalizedRaw.replace(/[ \t]+/g, " ");

  // 1. ยอดเงิน เช่น 1,250.00 บาท (matching user's script + fee-safe fallback)
  let amountMatch =
    text.match(/(?:จำนวน(?:เงิน)?|จํานวน(?:เงิน)?|ยอดโอน|Amount)\s*[^\d\n]{0,15}([\d,]+\.\d{2})/i) ||
    text.match(/([\d,]+\.\d{2})\s*(?:บาท|THB)/i);

  if (!amountMatch) {
    // Line-by-line fallback skipping Fee / ค่าธรรมเนียม
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (/ค่าธรรมเนียม|fee|balance|คงเหลือ/i.test(line)) continue;
      const m = line.match(/[฿]?\s*([\d,]+\.\d{2})\b/);
      if (m) {
        amountMatch = m;
        break;
      }
    }
  }

  const amount = amountMatch ? roundBaht(parseFloat(amountMatch[1].replace(/,/g, ""))) : null;

  // 2. เลขอ้างอิง / รหัสอ้างอิง (QR MiniQR tag 00.02 or OCR text)
  const qrMeta = parseMiniQrMeta(qrPayload);
  const refMatch = text.match(
    /(?:เลขที่รายการ|รหัสอ้างอิง|เลขอ้างอิง|Ref(?:erence)?\.?(?: No\.?)?)[:\s]*([A-Za-z0-9]{10,})/i
  );
  const ref = qrMeta.ref || (refMatch ? refMatch[1] : null);

  // 3. วันที่เวลา เช่น "29 พ.ย. 69 14:35" (plus English/numeric fallbacks)
  const thaiDateMatch = text.match(
    /(\d{1,2}\s*[ก-๙.]{2,12}\s*\d{2,4})\s*[,\-]?\s*(\d{1,2}:\d{2})/
  );
  const engDateMatch = !thaiDateMatch
    ? text.match(/(\d{1,2}\s*[A-Za-z]{3,9}\.?\s*\d{2,4})\s*[,\-]?\s*(\d{1,2}:\d{2})/)
    : null;
  const numDateMatch = !thaiDateMatch && !engDateMatch
    ? text.match(/(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})\s*[,\-]?\s*(\d{1,2}:\d{2})/)
    : null;

  const dateMatch = thaiDateMatch || engDateMatch || numDateMatch;
  const dateOnlyMatch = !dateMatch
    ? text.match(/(\d{1,2}\s*[ก-๙.]{2,12}\s*\d{2,4})/)
    : null;
  const timeOnlyMatch = !dateMatch
    ? text.match(/(?:\b)(\d{1,2}:\d{2})(?:\s*น\.)?/)
    : null;

  const rawDate = dateMatch ? dateMatch[1].trim() : dateOnlyMatch ? dateOnlyMatch[1].trim() : null;
  let time = dateMatch ? dateMatch[2] : timeOnlyMatch ? timeOnlyMatch[1] : null;
  if (time && /^\d:\d{2}$/.test(time)) {
    time = `0${time}`;
  }

  const dateISO = parseSlipDateToISO(rawDate);
  const bank = qrMeta.bankName || detectBankFromText(text);
  const senderName = extractSenderNameFromText(raw);

  const hasExplicitFailure = /ไม่สำเร็จ|ยกเลิก|ล้มเหลว|failed|cancel/i.test(text);
  const hasSuccessWord = /สำเร็จ|เรียบร้อย|successful|completed/i.test(text);
  const isSuccess = !hasExplicitFailure && (hasSuccessWord || (Boolean(qrPayload) && Boolean(amount && amount > 0)));

  return {
    amount: amount !== null && Number.isFinite(amount) && amount > 0 ? amount : null,
    ref,
    date: rawDate,
    dateISO,
    time,
    bank,
    senderName,
    isSuccess,
  };
}

/**
 * Decode QR code on Thai bank slips with multi-pass Jimp preprocessing + jsQR
 */
export async function readQR(buffer: Buffer): Promise<string | null> {
  const img = await JimpLib.read(buffer);

  const tryDecode = (im: Jimp): ReturnType<typeof jsQRFn> => {
    const { data, width, height } = im.bitmap;
    return jsQRFn(new Uint8ClampedArray(data), width, height);
  };

  // ลองหลายแบบ เพราะ QR บนสลิปมักเล็ก/ไม่คม
  let code = tryDecode(img.clone());
  if (!code) code = tryDecode(img.clone().greyscale().contrast(0.4));
  if (!code) code = tryDecode(img.clone().scale(2).greyscale());

  // Fallback crop bottom region (where Thai bank slip MiniQRs typically live)
  if (!code && img.bitmap.width >= 200 && img.bitmap.height >= 200) {
    const cropY = Math.floor(img.bitmap.height * 0.45);
    const cropH = img.bitmap.height - cropY;
    const bottomSlice = img.clone().crop(0, cropY, img.bitmap.width, cropH).scale(2).greyscale().contrast(0.35);
    code = tryDecode(bottomSlice);
  }

  return code ? code.data : null;
}

// Serialize Tesseract OCR calls through a reusable worker queue so traineddata downloads only once
let ocrWorkerPromise: Promise<Tesseract.Worker> | null = null;
let ocrQueue: Promise<unknown> = Promise.resolve();

async function getOcrWorker(): Promise<Tesseract.Worker> {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = Tesseract.createWorker("tha+eng", undefined, {
      cachePath: path.join(os.tmpdir(), "slipbuddy-tesseract-cache"),
      logger: () => {},
    }).catch((err) => {
      ocrWorkerPromise = null;
      throw err;
    });
  }
  return ocrWorkerPromise;
}

async function runOcrWithTimeout(buffer: Buffer, timeoutMs = 25000): Promise<{ text: string; confidence: number }> {
  const task = async () => {
    let timer: ReturnType<typeof setTimeout>;
    try {
      const recognizePromise = (async () => {
        try {
          const worker = await getOcrWorker();
          const { data } = await worker.recognize(buffer);
          return { text: data.text || "", confidence: Math.round(data.confidence || 0) };
        } catch (workerErr) {
          console.warn("[SLIP READER] Reusable OCR worker failed, falling back to direct Tesseract.recognize:", workerErr);
          ocrWorkerPromise = null;
          const { data } = await Tesseract.recognize(buffer, "tha+eng", {
            cachePath: path.join(os.tmpdir(), "slipbuddy-tesseract-cache"),
            logger: () => {},
          });
          return { text: data.text || "", confidence: Math.round(data.confidence || 0) };
        }
      })();

      return await Promise.race([
        recognizePromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("OCR_TIMEOUT")), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  };

  const run = ocrQueue.then(task, task);
  ocrQueue = run.catch(() => {});
  return run;
}

/**
 * Full slip inspection using the user's QR (Jimp + jsQR) + OCR (Tesseract tha+eng) pipeline
 */
export async function readSlipWithQrAndOcr(buffer: Buffer): Promise<SlipQrOcrOutput> {
  const [qrPayload, ocr] = await Promise.all([
    readQR(buffer).catch((err) => {
      console.warn("[SLIP READER] QR decode skipped/failed:", err?.message || err);
      return null;
    }),
    runOcrWithTimeout(buffer).catch((err) => {
      console.warn("[SLIP READER] OCR failed:", err?.message || err);
      return { text: "", confidence: 0 };
    }),
  ]);

  const qrMeta = parseMiniQrMeta(qrPayload);
  const parsed = parseSlipText(ocr.text, qrPayload);

  return {
    qrPayload,
    qrMeta,
    ...parsed,
    confidence: ocr.confidence,
    rawText: ocr.text,
  };
}

export function sanitizeBangkokSlipDate(rawDate?: string | null): string {
  const todayBkk = getBangkokDateString();
  const norm = parseSlipDateToISO(rawDate || null) || normalizeDateString(rawDate || undefined);
  if (!norm) return todayBkk;

  const parts = norm.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return todayBkk;
  }
  const [y, m, d] = parts;
  const currentYear = parseInt(todayBkk.slice(0, 4), 10);

  if (y < currentYear - 1 || y > currentYear + 1) {
    return todayBkk;
  }

  const parsedUtc = Date.UTC(y, m - 1, d);
  const check = new Date(parsedUtc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return todayBkk;
  }

  const [ty, tm, td] = todayBkk.split("-").map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  if (parsedUtc > todayUtc + 2 * 24 * 60 * 60 * 1000) {
    return todayBkk;
  }

  return norm;
}

export function normalizeSlipTime(rawTime?: string | null): string {
  let time = (rawTime || "").trim().replace(/\s*(น\.|am|pm)\s*/i, "").trim();
  if (/^\d:\d{2}/.test(time)) {
    time = `0${time}`;
  }
  if (time.length > 5) {
    time = time.slice(0, 5);
  }
  if (!/^\d{2}:\d{2}$/.test(time)) {
    return getBangkokTimeString();
  }
  return time;
}
