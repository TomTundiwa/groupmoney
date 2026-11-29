// ระบบอ่านสลิปโอนเงิน: อ่าน QR + OCR + ดึงยอด/วันเวลา/เลขอ้างอิง
// ติดตั้ง: npm install   |   รัน: npm start
const express = require('express');
const multer = require('multer');
const Jimp = require('jimp');
const jsQR = require('jsqr');
const Tesseract = require('tesseract.js');

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
});

// แปลงเลขไทยเป็นเลขอารบิก
const thaiToArabic = (s) => s.replace(/[๐-๙]/g, (d) => '๐๑๒๓๔๕๖๗๘๙'.indexOf(d));

function parseSlipText(raw) {
  const text = thaiToArabic(raw).replace(/[ \t]+/g, ' ');

  // ยอดเงิน เช่น 1,250.00 บาท
  const amountMatch =
    text.match(/(?:จำนวน|จํานวน|Amount)[^\d]{0,15}([\d,]+\.\d{2})/i) ||
    text.match(/([\d,]+\.\d{2})\s*(?:บาท|THB)/i);
  const amount = amountMatch ? parseFloat(amountMatch[1].replace(/,/g, '')) : null;

  // เลขอ้างอิง / รหัสอ้างอิง
  const refMatch = text.match(/(?:เลขที่รายการ|รหัสอ้างอิง|เลขอ้างอิง|Ref(?:erence)?\.?(?: No\.?)?)[:\s]*([A-Za-z0-9]{10,})/i);
  const ref = refMatch ? refMatch[1] : null;

  // วันที่เวลา เช่น 29 พ.ย. 69 14:35
  const dateMatch = text.match(/(\d{1,2}\s*[ก-๙.]{2,6}\s*\d{2,4})\s*[,\-]?\s*(\d{1,2}:\d{2})/);

  return {
    amount,
    ref,
    date: dateMatch ? dateMatch[1].trim() : null,
    time: dateMatch ? dateMatch[2] : null,
  };
}

async function readQR(buffer) {
  const img = await Jimp.read(buffer);
  const tryDecode = (im) => {
    const { data, width, height } = im.bitmap;
    return jsQR(new Uint8ClampedArray(data), width, height);
  };
  // ลองหลายแบบ เพราะ QR บนสลิปมักเล็ก/ไม่คม
  let code = tryDecode(img.clone());
  if (!code) code = tryDecode(img.clone().greyscale().contrast(0.4));
  if (!code) code = tryDecode(img.clone().scale(2).greyscale());
  return code ? code.data : null;
}

app.post('/read-slip', upload.single('slip'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'กรุณาอัปโหลดไฟล์ในฟิลด์ชื่อ "slip"' });

  try {
    const qrPayload = await readQR(req.file.buffer);

    const { data: ocr } = await Tesseract.recognize(req.file.buffer, 'tha+eng');
    const parsed = parseSlipText(ocr.text);

    res.json({
      ok: true,
      qrPayload, // ใช้ส่งไปตรวจกับ API ธนาคาร/SlipOK/EasySlip
      ...parsed,
      confidence: Math.round(ocr.confidence),
      rawText: ocr.text,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ตัวอย่างหน้าทดสอบอัปโหลด
app.get('/', (_req, res) => {
  res.send(`<form method="post" action="/read-slip" enctype="multipart/form-data">
    <input type="file" name="slip" accept="image/*" required>
    <button>อ่านสลิป</button></form>`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('slip-reader running on :' + PORT));
