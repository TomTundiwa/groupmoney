import express from "express";
import path from "path";
import multer from "multer";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import dotenv from "dotenv";
import heicConvert from "heic-convert";
import { getBangkokDateString, getBangkokTimeString, roundBaht, toAmount } from "./src/lib/carryover";
import {
  normalizeSlipTime,
  parseSlipText,
  readSlipWithQrAndOcr,
  sanitizeBangkokSlipDate,
  SlipQrOcrOutput,
} from "./server/slipReaderService";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
app.set("trust proxy", 1);

// Enable CORS across all endpoints
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization, x-requested-with");
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

// Set up large payload limits for base64 image transfers
app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ limit: "15mb", extended: true }));

// Health check endpoint
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});


// Shared Gemini API client initialization
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Multer middleware for direct multipart slip uploads (POST /read-slip)
const uploadSlip = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
});

// Helper to convert HEIC/HEIF buffer to JPEG buffer
async function convertHeicIfNeeded(buffer: Buffer, mimeType: string): Promise<{ buffer: Buffer; mimeType: string }> {
  const lower = (mimeType || "").toLowerCase();
  if (lower.includes("heic") || lower.includes("heif")) {
    try {
      console.log("HEIC/HEIF format detected. Converting to JPEG server-side...");
      const convertFn = typeof heicConvert === "function"
        ? heicConvert
        : (heicConvert as any).default || heicConvert;
      const outputBuffer = await convertFn({
        buffer,
        format: "JPEG",
        quality: 0.85,
      });
      console.log("HEIC/HEIF converted to JPEG successfully.");
      return { buffer: Buffer.from(outputBuffer), mimeType: "image/jpeg" };
    } catch (convErr: any) {
      console.error("Error during server-side HEIC conversion:", convErr);
    }
  }
  return { buffer, mimeType };
}

// Standalone multipart endpoint compatible with user's QR + OCR slip reader script
app.post("/read-slip", uploadSlip.single("slip"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ ok: false, error: 'กรุณาอัปโหลดไฟล์ในฟิลด์ชื่อ "slip"' });
  }
  try {
    const converted = await convertHeicIfNeeded(req.file.buffer, req.file.mimetype || "image/jpeg");
    const result = await readSlipWithQrAndOcr(converted.buffer);
    return res.json({
      ok: true,
      qrPayload: result.qrPayload,
      amount: result.amount,
      ref: result.ref,
      date: result.date,
      dateISO: result.dateISO,
      time: result.time,
      bank: result.bank,
      senderName: result.senderName,
      isSuccess: result.isSuccess,
      confidence: result.confidence,
      rawText: result.rawText,
    });
  } catch (err: any) {
    console.error("[/read-slip] Error:", err);
    return res.status(500).json({ ok: false, error: err?.message || "Failed to read slip" });
  }
});

// Server-side API endpoint to parse the uploaded transaction slip on the main server (QR + OCR Script + Gemini AI hybrid)
app.post("/api/parse-slip", async (req, res) => {
  try {
    const { imageBase64, mimeType } = req.body;

    if (!imageBase64 || !mimeType) {
      return res.status(400).json({
        success: false,
        error: "Missing imageBase64 or mimeType in request body.",
      });
    }

    const base64Data = imageBase64.includes(",") ? imageBase64.split(",")[1] : imageBase64;
    const rawBuffer = Buffer.from(base64Data, "base64");
    const { buffer: finalBuffer, mimeType: finalMimeType } = await convertHeicIfNeeded(rawBuffer, mimeType);
    const finalBase64Data = finalBuffer.toString("base64");

    const isTextSlip = finalMimeType.startsWith("text/") || finalMimeType === "application/csv";
    const isPdfSlip = finalMimeType === "application/pdf";

    // Step 1: Run the user's QR (Jimp + jsQR) + OCR (Tesseract tha+eng) script first
    let qrOcrResult: SlipQrOcrOutput | null = null;
    if (isTextSlip) {
      const rawText = finalBuffer.toString("utf8");
      const textParsed = parseSlipText(rawText, null);
      qrOcrResult = {
        ...textParsed,
        qrPayload: null,
        qrMeta: { bankCode: null, bankName: null, ref: null, countryCode: null },
        confidence: 100,
        rawText,
      };
    } else if (!isPdfSlip) {
      try {
        console.log("[SLIP PARSER] Running QR (jsQR) + OCR (Tesseract tha+eng) script...");
        qrOcrResult = await readSlipWithQrAndOcr(finalBuffer);
        console.log("[SLIP PARSER] QR + OCR script result:", {
          hasQR: Boolean(qrOcrResult.qrPayload),
          amount: qrOcrResult.amount,
          ref: qrOcrResult.ref,
          date: qrOcrResult.date,
          dateISO: qrOcrResult.dateISO,
          time: qrOcrResult.time,
          bank: qrOcrResult.bank,
          senderName: qrOcrResult.senderName,
          confidence: qrOcrResult.confidence,
        });
      } catch (ocrErr: any) {
        console.warn("[SLIP PARSER] QR + OCR pipeline error:", ocrErr?.message || ocrErr);
      }
    }

    const ocrHasCompleteData = Boolean(
      qrOcrResult &&
      qrOcrResult.amount &&
      qrOcrResult.amount > 0 &&
      qrOcrResult.senderName &&
      qrOcrResult.senderName.length >= 2 &&
      qrOcrResult.dateISO
    );

    const ocrHasUsableData = Boolean(
      qrOcrResult &&
      ((qrOcrResult.amount && qrOcrResult.amount > 0) || qrOcrResult.qrPayload || qrOcrResult.senderName || qrOcrResult.ref)
    );

    // If QR + OCR script already extracted everything cleanly, return directly without extra latency
    if (ocrHasCompleteData && qrOcrResult) {
      const scriptOnlyResult = {
        senderName: qrOcrResult.senderName!,
        amount: roundBaht(qrOcrResult.amount!),
        date: sanitizeBangkokSlipDate(qrOcrResult.dateISO || qrOcrResult.date),
        time: normalizeSlipTime(qrOcrResult.time),
        bank: qrOcrResult.bank || "ธนาคาร",
        isSuccess: qrOcrResult.isSuccess,
        method: qrOcrResult.qrPayload ? "QR + OCR (Script)" : "OCR (Tesseract Script)",
        ...(qrOcrResult.ref ? { ref: qrOcrResult.ref } : {}),
        ...(qrOcrResult.qrPayload ? { qrPayload: qrOcrResult.qrPayload } : {}),
        ...(qrOcrResult.confidence > 0 ? { confidence: qrOcrResult.confidence } : {}),
      };
      console.log("[SLIP PARSER] Returned directly from QR + OCR Script:", scriptOnlyResult);
      return res.json({ success: true, data: scriptOnlyResult });
    }

    // Step 2: If Gemini API Key is not configured, still succeed if QR+OCR found usable data
    if (!process.env.GEMINI_API_KEY) {
      if (ocrHasUsableData && qrOcrResult) {
        const fallbackScriptResult = {
          senderName: qrOcrResult.senderName || "ไม่ระบุชื่อผู้โอน",
          amount: roundBaht(qrOcrResult.amount || 0),
          date: sanitizeBangkokSlipDate(qrOcrResult.dateISO || qrOcrResult.date),
          time: normalizeSlipTime(qrOcrResult.time),
          bank: qrOcrResult.bank || "ธนาคาร",
          isSuccess: qrOcrResult.isSuccess,
          method: qrOcrResult.qrPayload ? "QR + OCR (Script)" : "OCR (Tesseract Script)",
          ...(qrOcrResult.ref ? { ref: qrOcrResult.ref } : {}),
          ...(qrOcrResult.qrPayload ? { qrPayload: qrOcrResult.qrPayload } : {}),
          ...(qrOcrResult.confidence > 0 ? { confidence: qrOcrResult.confidence } : {}),
        };
        return res.json({ success: true, data: fallbackScriptResult });
      }
      return res.status(500).json({
        success: false,
        error: "ไม่สามารถอ่านข้อมูลหลักจากสลิปได้และยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์หลัก",
      });
    }

    // Step 3: Use Gemini AI to fill missing senderName/amount/bank details and merge with QR + OCR metadata
    const ocrHintBlock = qrOcrResult
      ? `\nPre-extracted QR/OCR signals from slip script (verify against image):\n- QR Detected: ${qrOcrResult.qrPayload ? "YES" : "NO"}\n- OCR Amount: ${qrOcrResult.amount ?? "unknown"}\n- QR/OCR Bank: ${qrOcrResult.bank ?? "unknown"}\n- QR/OCR Ref: ${qrOcrResult.ref ?? "unknown"}\n- OCR Date/Time: ${qrOcrResult.date ?? ""} ${qrOcrResult.time ?? ""}\n`
      : "";

    const prompt = `Analyze this Thai bank transfer slip image and accurately extract the transaction details.
${ocrHintBlock}
CRITICAL PRIORITIES:
- SENDER NAME (ชื่อผู้โอน) and AMOUNT (จำนวนเงิน) are the MOST CRITICAL fields. You MUST pay 200% attention to these. Double-check all characters, vowels, and digits.

Follow these strict rules to ensure absolute accuracy:
1. SENDER NAME (เน้นเป็นพิเศษ):
   - Locate the SENDER's full name (ชื่อผู้โอน / จาก).
   - Look for labels: "ผู้โอน", "จาก", "บัญชีผู้โอน", "โอนโดย", "Transfer From", "From", "Snd:".
   - Arrow Rule: The FIRST block/name before the arrow is the SENDER (จาก). The SECOND block/name after the arrow is the RECIPIENT (ถึง). You MUST extract the SENDER!
   - Clean prefixes like "นาย", "นาง", "นางสาว", "น.ส.", "ด.ช.", "ด.ญ.", "MR.", "MRS.", "MS." while preserving every character, vowel, and tone mark accurately.

2. AMOUNT (เน้นเป็นพิเศษ):
   - Locate the main transfer amount (จำนวนเงิน / ยอดโอน). Ignore fee ("ค่าธรรมเนียม", "Fee") or remaining balance.

3. DATE & TIME:
   - Current Bangkok year is ${getBangkokDateString().slice(0, 4)} (B.E. ${parseInt(getBangkokDateString().slice(0, 4), 10) + 543}).
   - Convert Thai BE year (e.g. 69/2569 -> 2026) to YYYY-MM-DD, and time to HH:MM.

4. BANK NAME & TRANSACTION STATUS:
   - Identify originating bank (KBank, SCB, KTB, BBL, Krungsri, TTB, GSB, PromptPay, UOB).
   - Set isSuccess to true if transfer succeeded, false if draft/canceled/failed.`;

    const parts = isTextSlip
      ? [{ text: `${prompt}\n\nSlip text content:\n${finalBuffer.toString("utf8")}` }]
      : [
          {
            inlineData: {
              mimeType: finalMimeType,
              data: finalBase64Data,
            },
          },
          { text: prompt },
        ];

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        senderName: {
          type: Type.STRING,
          description: "ชื่อเต็มผู้โอนเงินที่ถูกต้องที่สุด (ภาษาไทย หรือ อังกฤษ) ต้องไม่มีคำนำหน้าชื่อ",
        },
        amount: {
          type: Type.NUMBER,
          description: "ตัวเลขยอดเงินที่โอนสำเร็จจริงๆ เท่านั้น (ห้ามรวมค่าธรรมเนียม)",
        },
        date: {
          type: Type.STRING,
          description: "วันที่ทำการโอน รูปแบบ YYYY-MM-DD",
        },
        time: {
          type: Type.STRING,
          description: "เวลาที่ทำการโอน รูปแบบ HH:MM",
        },
        bank: {
          type: Type.STRING,
          description: "ชื่อย่อหรือชื่อเต็มของธนาคาร เช่น KBank, SCB, PromptPay, KTB, BBL",
        },
        isSuccess: {
          type: Type.BOOLEAN,
          description: "เป็นหลักฐานการโอนเงินที่ถูกต้องและสำเร็จจริงหรือไม่",
        },
      },
      required: ["senderName", "amount", "date", "time", "bank", "isSuccess"],
    };

    let response;
    let lastError: any = null;
    let succeededModel = "";

    const modelsToTry = [
      "gemini-4-hydrogen",
      "gemini-3.1-flash-lite",
    ];

    const callWithTimeout = async <T,>(promise: Promise<T>, timeoutMs = 25000): Promise<T> => {
      let timer: ReturnType<typeof setTimeout>;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("AI_TIMEOUT")), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer!);
      }
    };

    const isFatalAuthError = (err: any): boolean => {
      const msg = String(err?.message || err || "");
      return (
        msg.includes("API_KEY_INVALID") ||
        msg.includes("PERMISSION_DENIED") ||
        msg.includes("API key not valid")
      );
    };

    for (const modelName of modelsToTry) {
      try {
        console.log(`[SLIP PARSER] Main server analyzing slip with ${modelName} (schema)...`);
        response = await callWithTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: { parts },
            config: {
              responseMimeType: "application/json",
              responseSchema,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          })
        );
        succeededModel = modelName;
        break;
      } catch (err: any) {
        console.warn(`[SLIP PARSER] Model ${modelName} with schema failed:`, err?.message || err);
        lastError = err;
        if (isFatalAuthError(err)) break;
      }
    }

    if (!response && !isFatalAuthError(lastError)) {
      for (const modelName of modelsToTry) {
        try {
          console.log(`[SLIP PARSER] Main server analyzing slip with ${modelName} (raw JSON)...`);
          response = await callWithTimeout(
            ai.models.generateContent({
              model: modelName,
              contents: { parts },
              config: {
                responseMimeType: "application/json",
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            })
          );
          succeededModel = modelName;
          break;
        } catch (err: any) {
          console.warn(`[SLIP PARSER] Model ${modelName} without schema failed:`, err?.message || err);
          lastError = err;
          if (isFatalAuthError(err)) break;
        }
      }
    }

    // If Gemini failed or timed out, seamlessly fall back to whatever QR + OCR extracted
    if (!response) {
      if (ocrHasUsableData && qrOcrResult) {
        const fallbackResult = {
          senderName: qrOcrResult.senderName || "ไม่ระบุชื่อผู้โอน",
          amount: roundBaht(qrOcrResult.amount || 0),
          date: sanitizeBangkokSlipDate(qrOcrResult.dateISO || qrOcrResult.date),
          time: normalizeSlipTime(qrOcrResult.time),
          bank: qrOcrResult.bank || "ธนาคาร",
          isSuccess: qrOcrResult.isSuccess,
          method: qrOcrResult.qrPayload ? "QR + OCR (Script)" : "OCR (Tesseract Script)",
          ...(qrOcrResult.ref ? { ref: qrOcrResult.ref } : {}),
          ...(qrOcrResult.qrPayload ? { qrPayload: qrOcrResult.qrPayload } : {}),
          ...(qrOcrResult.confidence > 0 ? { confidence: qrOcrResult.confidence } : {}),
        };
        console.warn("[SLIP PARSER] Gemini unavailable; returning QR + OCR script result:", fallbackResult);
        return res.json({ success: true, data: fallbackResult });
      }

      const errStr = typeof lastError === "string" ? lastError : (lastError?.message || JSON.stringify(lastError || ""));
      if (isFatalAuthError(lastError)) {
        throw new Error("GEMINI_API_KEY ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน กรุณาตรวจสอบคีย์ใน Settings > Secrets");
      }
      if (errStr.includes("AI_TIMEOUT")) {
        throw new Error("เซิร์ฟเวอร์ใช้เวลาอ่านสลิปนานเกินกำหนด กรุณาลองใหม่อีกครั้ง");
      }
      const isHighDemand = errStr.includes("503") || errStr.includes("high demand") || errStr.includes("UNAVAILABLE");
      const errorMsg = isHighDemand
        ? "ระบบ AI สแกนสลิปบนเซิร์ฟเวอร์หลักมีผู้ใช้งานหนาแน่นชั่วคราว กรุณาลองใหม่อีกครั้งใน 1-2 นาที หรือกรอกยอดเงินด้วยตนเอง"
        : `ไม่สามารถสแกนสลิปผ่านเซิร์ฟเวอร์หลักได้: ${errStr}`;
      throw new Error(errorMsg);
    }

    const resultText = response.text;
    if (!resultText) {
      throw new Error("Received an empty response text from Gemini.");
    }

    console.log(`[SLIP PARSER] Successfully parsed slip using model: ${succeededModel}`);

    const parseStructuredData = (text: string): any => {
      let cleaned = text.trim();
      const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/i;
      const match = cleaned.match(jsonBlockRegex);
      if (match && match[1]) {
        cleaned = match[1].trim();
      }
      const startIdx = cleaned.indexOf("{");
      const endIdx = cleaned.lastIndexOf("}");
      if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
        cleaned = cleaned.substring(startIdx, endIdx + 1);
      }

      try {
        return JSON.parse(cleaned);
      } catch (jsonErr) {
        const senderNameMatch = text.match(/"senderName"\s*:\s*"([^"]+)"/i);
        const amountMatch = text.match(/"amount"\s*:\s*"?([0-9,]+(?:\.[0-9]+)?)"?/i);
        const dateMatch = text.match(/"date"\s*:\s*"([^"]+)"/i);
        const timeMatch = text.match(/"time"\s*:\s*"([^"]+)"/i);
        const bankMatch = text.match(/"bank"\s*:\s*"([^"]+)"/i);
        const isSuccessMatch = text.match(/"isSuccess"\s*:\s*(true|false)/i);

        if (senderNameMatch || amountMatch) {
          return {
            senderName: senderNameMatch ? senderNameMatch[1] : "",
            amount: amountMatch ? toAmount(amountMatch[1]) : 0,
            date: dateMatch ? dateMatch[1] : "",
            time: timeMatch ? timeMatch[1] : "",
            bank: bankMatch ? bankMatch[1] : "",
            isSuccess: isSuccessMatch ? isSuccessMatch[1].toLowerCase() === "true" : true,
          };
        }
        throw jsonErr;
      }
    };

    const rawParsed = parseStructuredData(resultText);

    // Merge QR + OCR script outputs with Gemini extraction
    let senderName = (rawParsed.senderName || qrOcrResult?.senderName || "").trim();
    senderName = senderName.replace(/^(นาย|นาง|นางสาว|น\.ส\.|ด\.ช\.|ด\.ญ\.|mr\.|ms\.|mrs\.)\s*/i, "").trim();

    const geminiAmount = roundBaht(toAmount(rawParsed.amount));
    const finalAmount = geminiAmount > 0 ? geminiAmount : roundBaht(qrOcrResult?.amount || 0);
    const finalDate = sanitizeBangkokSlipDate(rawParsed.date || qrOcrResult?.dateISO || qrOcrResult?.date);
    const finalTime = normalizeSlipTime(rawParsed.time || qrOcrResult?.time);
    const finalBank = qrOcrResult?.qrMeta?.bankName || rawParsed.bank || qrOcrResult?.bank || "ธนาคาร";

    const usedQrOcr = Boolean(qrOcrResult && (qrOcrResult.qrPayload || qrOcrResult.amount || qrOcrResult.ref || qrOcrResult.rawText));
    const resultWithMethod = {
      senderName: senderName || "ไม่ระบุชื่อผู้โอน",
      amount: finalAmount,
      date: finalDate,
      time: finalTime,
      bank: finalBank,
      isSuccess: rawParsed.isSuccess !== false,
      method: usedQrOcr ? "QR + OCR + Gemini AI" : "เซิร์ฟเวอร์หลัก (Gemini AI)",
      ...(qrOcrResult?.ref ? { ref: qrOcrResult.ref } : {}),
      ...(qrOcrResult?.qrPayload ? { qrPayload: qrOcrResult.qrPayload } : {}),
      ...(qrOcrResult && qrOcrResult.confidence > 0 ? { confidence: qrOcrResult.confidence } : {}),
    };
    console.log("[SLIP PARSER] Hybrid Normalized Result:", resultWithMethod);

    return res.json({ success: true, data: resultWithMethod });
  } catch (error: any) {
    console.error("Error parsing slip:", error);
    return res.status(500).json({
      success: false,
      error: error.message || "Failed to process slip image.",
    });
  }
});

// Helper to validate Discord webhook URLs
const isValidDiscordWebhookUrl = (url: string): boolean => {
  if (!url || typeof url !== "string") return false;
  const pattern = /^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\/\d+\/[\w-]+/i;
  return pattern.test(url.trim());
};

// Discord Webhook: Test connection endpoint
app.post("/api/discord/test", async (req, res) => {
  try {
    const { webhookUrl, groupName, webhookType = "transaction" } = req.body;
    if (!webhookUrl || typeof webhookUrl !== "string") {
      return res.status(400).json({ success: false, error: "กรุณาระบุ Discord Webhook URL" });
    }
    if (!isValidDiscordWebhookUrl(webhookUrl.trim())) {
      return res.status(400).json({
        success: false,
        error: "รูปแบบ Webhook URL ไม่ถูกต้อง ต้องขึ้นต้นด้วย https://discord.com/api/webhooks/...",
      });
    }

    const isOverdue = webhookType === "overdue";

    const embed = isOverdue
      ? {
          title: "🚨 ทดสอบการเชื่อมต่อ Webhook แจ้งเตือนยอดค้าง สำเร็จ!",
          description: `ระบบแจ้งเตือนรายชื่อยอดค้างของก๊วน **${groupName || "ก๊วนออมเงิน"}** ได้เชื่อมต่อเรียบร้อยแล้ว 🎉\nพร้อมสำหรับการแจ้งเตือนรายชื่อคนค้างจ่าย สรุปยอดหนี้ และสะกิดสมาชิกที่ไม่โอนเงิน`,
          color: 0xEF4444, // Red
          fields: [
            { name: "🏢 กลุ่ม", value: groupName || "ก๊วนออมเงิน", inline: true },
            { name: "📌 ช่องทาง", value: "แจ้งเตือนรายชื่อยอดค้าง (Overdue)", inline: true },
            { name: "🕒 เวลาทดสอบ", value: new Date().toLocaleTimeString("th-TH"), inline: true },
          ],
          footer: {
            text: "Group Money Tracker • Overdue Reminder Webhook",
          },
          timestamp: new Date().toISOString(),
        }
      : {
          title: "🔔 ทดสอบการเชื่อมต่อ Discord Webhook สำเร็จ!",
          description: `ระบบแจ้งเตือนของก๊วน **${groupName || "ก๊วนออมเงิน"}** ได้เชื่อมต่อกับ Discord Webhook นี้เรียบร้อยแล้ว 🎉\nต่อไปเมื่อมีสมาชิกบันทึกสลิปหรือโอนเงินเข้ากลุ่ม ระบบจะแจ้งเตือนมายังห้องนี้อัตโนมัติ`,
          color: 0x5865F2, // Discord Blurple
          fields: [
            { name: "🏢 กลุ่ม", value: groupName || "ก๊วนออมเงิน", inline: true },
            { name: "🕒 เวลาทดสอบ", value: new Date().toLocaleTimeString("th-TH"), inline: true },
            { name: "🛡️ สถานะ", value: "พร้อมรับแจ้งเตือน (Active)", inline: true },
          ],
          footer: {
            text: "Group Money Tracker • Discord Notification",
          },
          timestamp: new Date().toISOString(),
        };

    const botUsername = isOverdue
      ? `แจ้งเตือนยอดค้าง • ${groupName || "ก๊วนออมเงิน"}`
      : "Group Money Bot";
    const botAvatar = isOverdue
      ? "https://cdn-icons-png.flaticon.com/512/5501/5501375.png"
      : "https://cdn-icons-png.flaticon.com/512/9028/9028031.png";

    const response = await fetch(webhookUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: botUsername,
        avatar_url: botAvatar,
        embeds: [embed],
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({
        success: false,
        error: `Discord ปฏิเสธคำขอ (${response.status}): ${errText || response.statusText}`,
      });
    }

    return res.json({ success: true, message: "ส่งข้อความทดสอบไปยัง Discord สำเร็จแล้ว!" });
  } catch (err: any) {
    console.error("Error in /api/discord/test:", err);
    return res.status(500).json({ success: false, error: err.message || "ไม่สามารถเชื่อมต่อไปยัง Discord ได้" });
  }
});

// Discord Webhook: Notify new transaction endpoint
app.post("/api/discord/notify-transaction", async (req, res) => {
  try {
    const {
      webhookUrl,
      groupName,
      memberNickname,
      memberName,
      amount,
      bank,
      date,
      time,
      notes,
      method,
      memberTotalPaid,
      targetAmount,
      progressPercent,
      weeklyAvailable,
      weeklyDeficit,
      hasSlipImage,
      slipImageUrl,
    } = req.body;

    if (!webhookUrl || !isValidDiscordWebhookUrl(webhookUrl.trim())) {
      return res.status(400).json({ success: false, error: "Invalid Discord Webhook URL." });
    }

    const formattedAmount = roundBaht(toAmount(amount)).toLocaleString("th-TH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const hasImage = Boolean(slipImageUrl || hasSlipImage);
    const hasWeeklyBreakdown = weeklyAvailable !== undefined && weeklyDeficit !== undefined;
    const weeklyStatusText = hasWeeklyBreakdown
      ? Number(weeklyDeficit) <= 0
        ? `ครบถ้วนแล้ว ฿${Number(targetAmount || 0).toLocaleString("th-TH")} (${progressPercent || 100}%)`
        : `฿${Math.max(0, Number(weeklyAvailable || 0)).toLocaleString("th-TH")} / ฿${Number(targetAmount || 0).toLocaleString("th-TH")} (${progressPercent || 0}% • ค้าง ฿${Number(weeklyDeficit).toLocaleString("th-TH")})`
      : `฿${Number(memberTotalPaid || 0).toLocaleString("th-TH")}${targetAmount ? ` / ฿${Number(targetAmount).toLocaleString("th-TH")} (${progressPercent || 0}%)` : ""}`;

    const embed: Record<string, any> = {
      title: `💸 แจ้งเตือนการโอนเงิน: ${groupName || "ก๊วนออมเงิน"}`,
      description: `**${memberNickname || "สมาชิก"}** ได้โอนเงินเข้ากลุ่มจำนวน **+฿${formattedAmount}** เรียบร้อยแล้ว!`,
      color: 0x10B981, // Emerald green
      fields: [
        {
          name: "👤 ผู้โอน",
          value: `${memberNickname || "สมาชิก"}${memberName && memberName !== memberNickname ? ` (${memberName})` : ""}`,
          inline: true,
        },
        {
          name: "💰 ยอดเงิน",
          value: `+฿${formattedAmount}`,
          inline: true,
        },
        {
          name: "🏦 ธนาคาร/ช่องทาง",
          value: bank || "ธนาคาร",
          inline: true,
        },
        {
          name: "📅 วันและเวลา",
          value: `${date || "-"} ${time || ""}`,
          inline: true,
        },
        {
          name: hasWeeklyBreakdown ? "📊 สถานะสัปดาห์นี้" : "📊 ยอดสะสมรวม",
          value: weeklyStatusText,
          inline: true,
        },
        ...(hasWeeklyBreakdown
          ? [
              {
                name: "🏆 ยอดสะสมทั้งหมด",
                value: `฿${Number(memberTotalPaid || 0).toLocaleString("th-TH")}`,
                inline: true,
              },
            ]
          : []),
        {
          name: "⚙️ วิธีบันทึก",
          value: `${method || "บันทึกข้อมูล"}${hasImage ? " (📎 แนบรูปสลิป)" : ""}`,
          inline: true,
        },
        ...(notes ? [{ name: "📝 บันทึกช่วยจำ", value: notes, inline: false }] : []),
      ],
      footer: {
        text: `Group Money Tracker • ${groupName || "ก๊วนออมเงิน"}`,
      },
      timestamp: new Date().toISOString(),
    };

    let formData: FormData | null = null;

    // Attach slip image to Discord webhook if provided
    if (slipImageUrl && typeof slipImageUrl === "string" && slipImageUrl.trim()) {
      const cleanUrl = slipImageUrl.trim();
      if (cleanUrl.startsWith("data:")) {
        try {
          const match = cleanUrl.match(/^data:([^;]+);base64,(.+)$/);
          if (match) {
            const mimeType = match[1] || "image/jpeg";
            const base64Data = match[2];
            const buffer = Buffer.from(base64Data, "base64");

            let ext = "jpg";
            if (mimeType.includes("png")) ext = "png";
            else if (mimeType.includes("webp")) ext = "webp";
            else if (mimeType.includes("gif")) ext = "gif";
            else if (mimeType.includes("heic")) ext = "heic";

            const filename = `slip-${Date.now()}.${ext}`;

            // Reference file attachment in Discord embed
            embed.image = {
              url: `attachment://${filename}`,
            };

            formData = new FormData();
            formData.append(
              "payload_json",
              JSON.stringify({
                username: "Group Money Bot",
                avatar_url: "https://cdn-icons-png.flaticon.com/512/9028/9028031.png",
                embeds: [embed],
              })
            );

            const blob = new Blob([buffer], { type: mimeType });
            formData.append("files[0]", blob, filename);
          }
        } catch (imgErr) {
          console.warn("Failed to process slip image base64 for Discord webhook:", imgErr);
        }
      } else if (cleanUrl.startsWith("http://") || cleanUrl.startsWith("https://")) {
        embed.image = {
          url: cleanUrl,
        };
      }
    }

    let response: Response;
    if (formData) {
      response = await fetch(webhookUrl.trim(), {
        method: "POST",
        body: formData,
      });
    } else {
      response = await fetch(webhookUrl.trim(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "Group Money Bot",
          avatar_url: "https://cdn-icons-png.flaticon.com/512/9028/9028031.png",
          embeds: [embed],
        }),
      });
    }

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({
        success: false,
        error: `Discord returned ${response.status}: ${errText}`,
      });
    }

    return res.json({ success: true, hasAttachedImage: Boolean(formData || embed.image) });
  } catch (err: any) {
    console.error("Error in /api/discord/notify-transaction:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to notify Discord." });
  }
});

// Import Discord Bot Service
import {
  discordBotManager,
  buildCheckEmbed,
  buildOverdueEmbed,
  buildBalanceEmbed,
  buildHelpEmbed,
  fetchGroupData,
} from "./server/discordBotService";

// Discord Bot: Get connection status for a group
app.get("/api/discord/bot/status/:groupId", (req, res) => {
  const { groupId } = req.params;
  const status = discordBotManager.getBotStatus(groupId);
  return res.json({ success: true, ...status });
});

// Discord Bot: Connect or reconnect bot for a group
app.post("/api/discord/bot/connect", async (req, res) => {
  try {
    const { groupId, botToken, channelId } = req.body;
    if (!groupId || !botToken) {
      return res.status(400).json({ success: false, error: "Missing groupId or botToken." });
    }

    const result = await discordBotManager.connectBot(groupId, botToken, channelId);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }

    const status = discordBotManager.getBotStatus(groupId);
    return res.json({
      success: true,
      message: `เชื่อมต่อ Discord Bot สำเร็จในชื่อ ${status.botUsername || "Bot"}! พร้อมรับคำสั่ง !เช็ค และ !ยอดเงิน แล้ว`,
      botUsername: status.botUsername,
    });
  } catch (err: any) {
    console.error("Error connecting Discord Bot:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to connect bot." });
  }
});

// Discord Bot: Disconnect bot
app.post("/api/discord/bot/disconnect", (req, res) => {
  const { groupId } = req.body;
  if (groupId) {
    discordBotManager.disconnectBot(groupId);
  }
  return res.json({ success: true, message: "ตัดการเชื่อมต่อ Discord Bot สำเร็จ" });
});

// Discord Command Execution & Preview Endpoint (Supports !เช็ค, !ยอดเงิน, !คำสั่ง)
// Can be called to test preview in UI or push to Discord webhook directly
app.post("/api/discord/command", async (req, res) => {
  try {
    const {
      groupId,
      command,
      sendToWebhook,
      webhookUrl,
      group: clientGroup,
      members: clientMembers,
      transactions: clientTransactions,
    } = req.body;
    if (!groupId || !command) {
      return res.status(400).json({ success: false, error: "Missing groupId or command." });
    }

    let data: { group: any; members: any[]; transactions: any[] } | null = null;
    if (clientGroup && clientMembers && Array.isArray(clientMembers) && clientMembers.length > 0) {
      data = {
        group: clientGroup,
        members: clientMembers,
        transactions: clientTransactions || [],
      };
    } else if (groupId) {
      data = await fetchGroupData(groupId);
    }

    if (!data) {
      return res.status(404).json({ success: false, error: "Group not found." });
    }

    const cmd = String(command).trim().toLowerCase();
    let embed;
    const isOverdueCheck =
      cmd.startsWith("!เช็ค") ||
      cmd.startsWith("!check") ||
      cmd.startsWith("!ค้าง") ||
      cmd.startsWith("!หนี้");

    if (
      cmd.startsWith("!เช็คก่อน") ||
      cmd.startsWith("!checkprev") ||
      cmd.startsWith("!เช็คอาทิตย์ก่อน") ||
      cmd.startsWith("!เช็คสัปดาห์ก่อน") ||
      cmd.startsWith("!ค้างก่อน")
    ) {
      embed = buildCheckEmbed(data.group, data.members, data.transactions, "previous");
    } else if (
      cmd.startsWith("!ค้าง") ||
      cmd.startsWith("!หนี้") ||
      cmd.startsWith("!overdue")
    ) {
      embed = buildOverdueEmbed(data.group, data.members, data.transactions, "current");
    } else if (
      cmd.startsWith("!เช็ค") ||
      cmd.startsWith("!check") ||
      cmd.startsWith("!เช็คปัจจุบัน")
    ) {
      embed = buildCheckEmbed(data.group, data.members, data.transactions, "current");
    } else if (
      cmd.startsWith("!ยอดเงิน") ||
      cmd.startsWith("!balance") ||
      cmd.startsWith("!เงิน") ||
      cmd.startsWith("!money")
    ) {
      embed = buildBalanceEmbed(data.group, data.members, data.transactions);
    } else {
      embed = buildHelpEmbed(data.group);
    }

    let webhookResult = null;
    const targetWebhook =
      webhookUrl ||
      (isOverdueCheck && data.group.discordOverdueWebhookUrl
        ? data.group.discordOverdueWebhookUrl
        : data.group.discordWebhookUrl);

    if (sendToWebhook && targetWebhook && isValidDiscordWebhookUrl(targetWebhook)) {
      try {
        const payload: Record<string, any> = {
          username: isOverdueCheck
            ? `แจ้งเตือนยอดค้าง • ${data.group.name || "ก๊วนออมเงิน"}`
            : (data.group.name ? `Group Money • ${data.group.name}` : "Group Money Bot"),
          avatar_url: isOverdueCheck
            ? "https://cdn-icons-png.flaticon.com/512/5501/5501375.png"
            : "https://cdn-icons-png.flaticon.com/512/9028/9028031.png",
          embeds: [embed],
        };

        if (isOverdueCheck && data.group.discordOverdueMentionText?.trim()) {
          payload.content = data.group.discordOverdueMentionText.trim();
        }

        const discordRes = await fetch(targetWebhook.trim(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        webhookResult = {
          sent: discordRes.ok,
          status: discordRes.status,
        };
      } catch (err: any) {
        webhookResult = { sent: false, error: err.message };
      }
    }

    return res.json({
      success: true,
      command,
      embed,
      webhookResult,
    });
  } catch (err: any) {
    console.error("Error executing discord command:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to execute command." });
  }
});

// Discord Webhook: Notify overdue / outstanding balance members list
app.post("/api/discord/notify-overdue", async (req, res) => {
  try {
    const {
      webhookUrl,
      groupId,
      period = "current",
      customTitle,
      mentionText,
      customNote,
      group: clientGroup,
      members: clientMembers,
      transactions: clientTransactions,
    } = req.body;

    if (!webhookUrl || typeof webhookUrl !== "string") {
      return res.status(400).json({ success: false, error: "กรุณาระบุ Webhook URL แจ้งเตือนยอดค้าง" });
    }
    if (!isValidDiscordWebhookUrl(webhookUrl.trim())) {
      return res.status(400).json({
        success: false,
        error: "รูปแบบ Webhook URL ไม่ถูกต้อง ต้องขึ้นต้นด้วย https://discord.com/api/webhooks/...",
      });
    }

    // Use client provided payload if available (matching exact active screen state), or fetch from Firestore
    let data: { group: any; members: any[]; transactions: any[] } | null = null;
    if (clientGroup && clientMembers && Array.isArray(clientMembers) && clientMembers.length > 0) {
      data = {
        group: clientGroup,
        members: clientMembers,
        transactions: clientTransactions || [],
      };
    } else if (groupId) {
      data = await fetchGroupData(groupId);
    }

    if (!data || !data.group) {
      return res.status(404).json({ success: false, error: "ไม่พบข้อมูลกลุ่มหรือสมาชิกสำหรับสรุปยอดค้าง" });
    }

    const embed = buildOverdueEmbed(
      data.group,
      data.members,
      data.transactions,
      period === "previous" ? "previous" : "current"
    );

    if (customTitle && typeof customTitle === "string" && customTitle.trim()) {
      embed.title = customTitle.trim();
    }

    if (customNote && typeof customNote === "string" && customNote.trim()) {
      embed.description = `📢 **${customNote.trim()}**\n\n${embed.description || ""}`;
    }

    const payload: Record<string, any> = {
      username: `แจ้งเตือนยอดค้าง • ${data.group.name}`,
      avatar_url: "https://cdn-icons-png.flaticon.com/512/5501/5501375.png",
      embeds: [embed],
    };

    if (mentionText && typeof mentionText === "string" && mentionText.trim()) {
      payload.content = mentionText.trim();
    }

    const response = await fetch(webhookUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({
        success: false,
        error: `Discord ปฏิเสธคำขอ (${response.status}): ${errText || response.statusText}`,
      });
    }

    return res.json({
      success: true,
      message: "ส่งแจ้งเตือนรายชื่อยอดค้างไปยัง Discord สำเร็จแล้ว!",
      embed,
    });
  } catch (err: any) {
    console.error("Error in /api/discord/notify-overdue:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "เกิดข้อผิดพลาดในการส่งแจ้งเตือนยอดค้างไปยัง Discord",
    });
  }
});

// Import Overdue Scheduler Service
import {
  overdueScheduler,
  executeScheduledOverdueBroadcast,
  sendOverdueBroadcastForGroup,
  resetTodaySentSlots,
  SCHEDULED_BANGKOK_HOURS,
  SCHEDULED_TIME_SLOT_LABELS,
  SCHEDULED_BANGKOK_TIME_SLOTS,
} from "./server/overdueScheduler";

// Endpoint to check scheduler status
app.get("/api/discord/scheduler/status", (req, res) => {
  const status = overdueScheduler.getStatus();
  const publicAppUrl = process.env.APP_URL || "";
  const cronPingUrl = publicAppUrl
    ? `${publicAppUrl}/api/cron/overdue`
    : "/api/cron/overdue";

  return res.json({
    success: true,
    ...status,
    appUrl: publicAppUrl,
    cronPingUrl,
  });
});

// Endpoint for client heartbeat and external cron pings (supports both GET and POST)
app.all(
  ["/api/discord/scheduler/check", "/api/discord/scheduler/cron-ping", "/api/cron/overdue"],
  async (req, res) => {
    try {
      const force = req.query.force === "true" || req.body?.force === true;
      const bypass = req.query.bypass === "true" || req.body?.bypass === true || force;
      const slot = (req.query.slot as string) || req.body?.slot;
      const result = await overdueScheduler.checkTick(slot, bypass);
      const status = overdueScheduler.getStatus();
      return res.json({
        success: true,
        message: "Automated overdue check processed successfully",
        result,
        status,
      });
    } catch (err: any) {
      console.error("[CRON] Error during scheduler check:", err);
      return res.status(500).json({ success: false, error: err.message || "Scheduler check failed" });
    }
  }
);

// Endpoint to reset today's sent slots so the schedule can be tested or re-run
app.post("/api/discord/scheduler/reset-today", async (req, res) => {
  try {
    const { groupId } = req.body || {};
    const result = await resetTodaySentSlots(groupId);
    return res.json({
      success: true,
      message: `รีเซ็ตสถานะการส่งของวันนี้เรียบร้อยแล้ว (${result.count} กลุ่ม) สามารถเริ่มส่งตามรอบเวลาใหม่ได้ทันที`,
      ...result,
    });
  } catch (err: any) {
    console.error("Error resetting today's sent slots:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to reset today's slots" });
  }
});

// Endpoint to manually trigger scheduled run for testing (e.g. from UI)
app.post("/api/discord/scheduler/trigger-now", async (req, res) => {
  try {
    const { timeSlot, bypassDedup = true } = req.body;
    const result = await executeScheduledOverdueBroadcast(timeSlot || undefined, bypassDedup);
    return res.json({
      success: true,
      message: `ดำเนินการส่งแจ้งเตือนยอดค้างเรียบร้อย: ตรวจสอบ ${result.checked} กลุ่ม, ส่งสำเร็จ ${result.sent} รายการ (รอบเวลา ${result.timeSlot} น.)`,
      ...result,
    });
  } catch (err: any) {
    console.error("Error triggering scheduled broadcast:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to trigger scheduled run" });
  }
});

// Dynamic XML Sitemap Endpoint
app.get("/sitemap.xml", (req, res) => {
  res.header("Content-Type", "application/xml");
  const appUrl = process.env.APP_URL || "https://slipbuddy.demo";
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${appUrl}/</loc>
    <lastmod>2026-07-11</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>`;
  res.send(sitemap);
});

// Global Express Error Handler to prevent HTML error pages on API calls
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error(`[Server Error] ${req.method} ${req.url}:`, err);
  if (res.headersSent) {
    return next(err);
  }
  if (req.path.startsWith("/api/") || req.originalUrl.startsWith("/api/")) {
    return res.status(err.status || err.statusCode || 500).json({
      success: false,
      error: err.message || "เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์",
    });
  }
  return next(err);
});

// Catch-all for undefined API endpoints to ensure valid JSON response instead of HTML
app.all("/api/*", (req, res) => {
  res.status(404).json({
    success: false,
    error: `API route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Vite middleware and asset serving
async function startServer() {
  const isProduction =
    process.env.NODE_ENV === "production" ||
    (typeof __filename !== "undefined" && (__filename.endsWith(".cjs") || __filename.includes("dist")));

  let activeFrontendHandler: express.RequestHandler | null = null;

  if (!isProduction) {
    // Delegate non-API requests through activeFrontendHandler once Vite finishes booting,
    // so /api/* routes are immediately live on port 3000 without any startup gap.
    app.use((req, res, next) => {
      if (activeFrontendHandler) {
        return activeFrontendHandler(req, res, next);
      }
      if (req.path.startsWith("/api/")) {
        return next();
      }
      res.setHeader("Retry-After", "1");
      return res.status(503).send("กำลังเตรียมหน้าเว็บ กรุณารอสักครู่แล้วรีเฟรช...");
    });
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", async () => {
    console.log(`Server running on http://localhost:${PORT}`);
    // Start automated overdue notification scheduler (6:00, 12:00, 15:00, 20:00 Bangkok time)
    try {
      overdueScheduler.start();
    } catch (schedErr) {
      console.error("Failed to start overdue scheduler:", schedErr);
    }

    if (!isProduction) {
      try {
        const { createServer: createViteServer } = await import("vite");
        const vite = await createViteServer({
          server: {
            middlewareMode: true,
            hmr: false,
            ws: false,
            watch: null,
          },
          appType: "spa",
        });

        const viteRouter = express.Router();
        // Prevent @vite/client from opening a failing WebSocket to port 24678 when HMR is disabled
        viteRouter.get("/@vite/client", async (_req, res, next) => {
          try {
            const transformed = await vite.transformRequest("/@vite/client");
            if (!transformed?.code) {
              return next();
            }
            const startMarker = "const transport = normalizeModuleRunnerTransport(";
            const endMarker = "let willUnload = false;";
            const startIdx = transformed.code.indexOf(startMarker);
            const endIdx = transformed.code.indexOf(endMarker);

            let code = transformed.code;
            if (startIdx !== -1 && endIdx > startIdx) {
              const noopTransport =
                "const transport = normalizeModuleRunnerTransport({\n" +
                "  async connect() {},\n" +
                "  async disconnect() {},\n" +
                "  send() {}\n" +
                "});\n";
              code = code.slice(0, startIdx) + noopTransport + code.slice(endIdx);
            }

            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache");
            return res.status(200).send(code);
          } catch (err) {
            return next(err);
          }
        });
        viteRouter.use(vite.middlewares);
        activeFrontendHandler = viteRouter;
      } catch (viteErr) {
        console.warn("Could not start Vite dev middleware, serving static dist instead:", viteErr);
        const distPath = path.join(process.cwd(), "dist");
        const fallbackRouter = express.Router();
        fallbackRouter.use(express.static(distPath));
        fallbackRouter.get("*", (_req, res) => {
          res.sendFile(path.join(distPath, "index.html"));
        });
        activeFrontendHandler = fallbackRouter;
      }
    }
  });
}

startServer();
