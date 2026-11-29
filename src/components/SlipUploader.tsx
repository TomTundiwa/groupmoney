import React, { useState, useRef } from "react";
import { Member, ParsedSlipResult, Transaction } from "../types";
import { UploadCloud, FileText, Check, AlertCircle, Loader2, RefreshCw, UserPlus, Copy } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { safeFetchJson } from "../lib/safeApi";
import { getBangkokDateString, getBangkokTimeString, normalizeDateString, roundBaht, toAmount } from "../lib/carryover";

interface SlipUploaderProps {
  members: Member[];
  existingTransactions?: Transaction[];
  onUploadSuccess: (
    parsed: ParsedSlipResult,
    memberId: string,
    createMemberName: string | null,
    createMemberNickname: string | null,
    slipImageUrl?: string | null
  ) => void;
  activeGroupId: string;
  profileMemberId?: string;
  profileRealName?: string;
  profileNickname?: string;
  onViewTransactions?: () => void;
}

export default function SlipUploader({
  members,
  existingTransactions = [],
  onUploadSuccess,
  activeGroupId,
  profileMemberId = "",
  profileRealName = "",
  profileNickname = "",
  onViewTransactions,
}: SlipUploaderProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [slipImageBase64, setSlipImageBase64] = useState<string | null>(null);

  // Result form states
  const [parsedResult, setParsedResult] = useState<ParsedSlipResult | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [createNewMember, setCreateNewMember] = useState<boolean>(false);
  const [newMemberNickname, setNewMemberNickname] = useState<string>("");

  // Auto-Success State
  const [successInfo, setSuccessInfo] = useState<{
    amount: number;
    nickname: string;
    isNew: boolean;
    senderName: string;
    bank: string;
    date: string;
    time: string;
    method?: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const isSubmittingRef = useRef(false);

  const duplicateTxMatch = parsedResult
    ? existingTransactions.find((tx) => {
        if (createNewMember || !selectedMemberId) return false;
        if (tx.memberId !== selectedMemberId) return false;
        const parsedAmt = roundBaht(toAmount(parsedResult.amount));
        const txAmt = roundBaht(toAmount(tx.amount));
        if (parsedAmt <= 0 || Math.abs(parsedAmt - txAmt) >= 0.01) return false;
        const parsedDate = normalizeDateString(parsedResult.date);
        const txDate = normalizeDateString(tx.date);
        if (!parsedDate || parsedDate !== txDate) return false;
        const pTime = (parsedResult.time || "").trim().slice(0, 5);
        const tTime = (tx.time || "").trim().slice(0, 5);
        return !pTime || !tTime || pTime === tTime;
      })
    : undefined;

  const handleCopyAccount = () => {
    navigator.clipboard.writeText("132-2539319");
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Drag and Drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      await processFile(files[0]);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      await processFile(files[0]);
    }
  };

  // Convert file to Base64 and send to server API for Gemini processing
  const processFile = async (file: File) => {
    if (file.size > 15 * 1024 * 1024) {
      setError("ไฟล์มีขนาดใหญ่เกินไป (จำกัดไม่เกิน 15MB)");
      return;
    }

    let mimeType = file.type;
    const fileName = file.name.toLowerCase();

    // Fallbacks for files without mimeType resolved by the browser (e.g. some HEIC/HEIF or PDFs)
    if (!mimeType) {
      if (fileName.endsWith(".heic")) mimeType = "image/heic";
      else if (fileName.endsWith(".heif")) mimeType = "image/heif";
      else if (fileName.endsWith(".pdf")) mimeType = "application/pdf";
      else if (fileName.endsWith(".png")) mimeType = "image/png";
      else if (fileName.endsWith(".webp")) mimeType = "image/webp";
      else if (fileName.endsWith(".jpg") || fileName.endsWith(".jpeg")) mimeType = "image/jpeg";
      else if (fileName.endsWith(".txt")) mimeType = "text/plain";
      else if (fileName.endsWith(".csv")) mimeType = "text/csv";
      else mimeType = "text/plain"; // fallback
    }

    setLoading(true);
    setError(null);
    setParsedResult(null);
    setSuccessInfo(null);

    try {
      setLoadingStep("กำลังอัปโหลดและเตรียมไฟล์สลิป...");
      const [base64, compressed] = await Promise.all([
        convertToBase64(file),
        compressImage(file, 900, 0.75),
      ]);
      setSlipImageBase64(compressed || base64);

      let uploadBase64 = base64;
      let uploadMimeType = mimeType;
      if (file.type.startsWith("image/") && base64.length > 3_500_000) {
        const ocrCompressed = await compressImage(file, 1600, 0.85);
        if (ocrCompressed) {
          uploadBase64 = ocrCompressed;
          uploadMimeType = "image/jpeg";
        }
      }

      setLoadingStep("กำลังอ่านและวิเคราะห์สลิปบนเซิร์ฟเวอร์หลัก...");
      const { ok, data: resJson, error: fetchErr } = await safeFetchJson<any>("/api/parse-slip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: uploadBase64,
          mimeType: uploadMimeType,
        }),
      });

      if (!ok || !resJson?.success) {
        throw new Error(resJson?.error || fetchErr || "ไม่สามารถอ่านข้อมูลสลิปนี้ได้");
      }

      const parsed: ParsedSlipResult = resJson.data;

      // Set the parsed result to the form so user can review and edit
      setParsedResult(parsed);

      // Perform auto-matching for the dropdown pre-selection
      const matched = autoMatchMember(parsed.senderName, members);
      if (matched) {
        setSelectedMemberId(matched.id);
        setCreateNewMember(false);
        setNewMemberNickname("");
      } else {
        setSelectedMemberId("new");
        setCreateNewMember(true);
        const cleanName = parsed.senderName.replace(/^(นาย|นาง|นางสาว|น\.ส\.|mr\.|ms\.)/i, "").trim();
        const nickname = cleanName.split(" ")[0] || "เพื่อนใหม่";
        setNewMemberNickname(nickname);
      }

      // If isSuccess is false, show warning inside confirm form but don't block
      if (!parsed.isSuccess) {
        setError("คำเตือน: AI ตรวจไม่พบข้อมูลที่ระบุว่าเป็นการโอนเงินสำเร็จบนสลิปนี้ กรุณาตรวจสอบยอดเงินและรายละเอียดอย่างระมัดระวัง");
      } else {
        setError(null);
      }

    } catch (err: any) {
      console.error(err);
      let msg = err.message || "ประเภทไฟล์หรือภาพไม่ชัด";
      if (typeof msg === "string" && (msg.includes("503") || msg.includes("high demand") || msg.includes("UNAVAILABLE"))) {
        msg = "ระบบ AI มีผู้ใช้งานหนาแน่นชั่วคราว กรุณาลองใหม่ในอีกสักครู่";
      }
      setError(
        `สแกนสลิปผ่าน AI ไม่สำเร็จ (${msg}) แต่คุณสามารถตรวจสอบ/กรอกรายละเอียดสลิปเพื่อบันทึกได้ทันที!`
      );
      
      // Open the manual entry form automatically pre-filled so the user is never blocked
      setParsedResult({
        senderName: "",
        amount: 0,
        date: getBangkokDateString(file.lastModified || Date.now()),
        time: getBangkokTimeString(file.lastModified || Date.now()),
        bank: "โอนเงินผ่านระบบธนาคาร",
        isSuccess: true, // true so manual bypass doesn't trigger AI success warning banner
      });
      setSelectedMemberId("new");
      setCreateNewMember(true);
      setNewMemberNickname("");
    } finally {
      setLoading(false);
    }
  };

  const compressImage = (file: File, maxDim = 900, quality = 0.75): Promise<string> => {
    return new Promise((resolve) => {
      if (!file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => resolve("");
        reader.readAsDataURL(file);
        return;
      }
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        let width = img.width;
        let height = img.height;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", quality));
        } else {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => resolve("");
          reader.readAsDataURL(file);
        }
      };
      img.onerror = () => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => resolve("");
        reader.readAsDataURL(file);
      };
      img.src = objectUrl;
    });
  };

  const convertToBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = (error) => reject(error);
    });
  };

  // Fuzzy match name or nickname
  const autoMatchMember = (parsedName: string, memberList: Member[]): Member | null => {
    if (!parsedName) return null;
    const lowerParsed = parsedName.toLowerCase();

    // 0. Check if it matches the current user's profile names
    if (profileMemberId) {
      const myMember = memberList.find((m) => m.id === profileMemberId);
      if (myMember) {
        const name = myMember.name.toLowerCase();
        const nickname = myMember.nickname.toLowerCase();
        const profileReal = profileRealName?.toLowerCase();
        const profileNick = profileNickname?.toLowerCase();

        if (
          (profileReal && (lowerParsed.includes(profileReal) || profileReal.includes(lowerParsed))) ||
          (profileNick && (lowerParsed.includes(profileNick) || profileNick.includes(lowerParsed))) ||
          lowerParsed.includes(name) || name.includes(lowerParsed) ||
          (nickname && (lowerParsed.includes(nickname) || nickname.includes(lowerParsed)))
        ) {
          return myMember;
        }
      }
    }

    // 1. Try exact or full contains match
    for (const member of memberList) {
      const name = member.name.toLowerCase();
      const nickname = member.nickname.toLowerCase();

      if (lowerParsed.includes(name) || name.includes(lowerParsed)) return member;
      if (nickname && (lowerParsed.includes(nickname) || nickname.includes(lowerParsed))) return member;
    }

    return null;
  };

  // Form submit handler
  const handleConfirmSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedResult || isSubmittingRef.current) return;

    // Validate manual override modifications
    const finalAmount = roundBaht(toAmount(parsedResult.amount));
    if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
      alert("กรุณาระบุจำนวนเงินโอนที่ถูกต้อง");
      return;
    }

    if (!createNewMember && !selectedMemberId) {
      alert("กรุณาเลือกรายชื่อเพื่อนที่ต้องการจับคู่ยอดเงิน หรือเลือกเพิ่มรายชื่อเพื่อนใหม่");
      return;
    }

    if (createNewMember && !parsedResult.senderName.trim()) {
      alert("กรุณาระบุชื่อคนโอนเงิน");
      return;
    }

    isSubmittingRef.current = true;
    try {
      const normalizedDate = normalizeDateString(parsedResult.date) || getBangkokDateString();
      const normalizedResult: ParsedSlipResult = {
        ...parsedResult,
        amount: finalAmount,
        date: normalizedDate,
        time: (parsedResult.time || "").trim() || getBangkokTimeString(),
      };

      onUploadSuccess(
        normalizedResult,
        createNewMember ? "new" : selectedMemberId,
        createNewMember ? parsedResult.senderName : null,
        createNewMember ? newMemberNickname : null,
        slipImageBase64
      );

      // Show success info panel
      const matched = members.find((m) => m.id === selectedMemberId);
      setSuccessInfo({
        amount: finalAmount,
        nickname: createNewMember ? (newMemberNickname || "เพื่อนใหม่") : (matched?.nickname || matched?.name || "เพื่อน"),
        isNew: createNewMember,
        senderName: parsedResult.senderName || "ผู้โอนเงิน",
        bank: parsedResult.bank || "ธนาคาร",
        date: normalizedResult.date,
        time: normalizedResult.time,
        method: parsedResult.method || "Gemini AI",
      });

      // Automatically reset / dismiss after 6 seconds
      const targetAmount = finalAmount;
      const targetSender = parsedResult.senderName;
      setTimeout(() => {
        setSuccessInfo((prev) => {
          if (prev && prev.amount === targetAmount && prev.senderName === targetSender) {
            return null;
          }
          return prev;
        });
      }, 6000);

      // Reset Form
      setParsedResult(null);
      setSlipImageBase64(null);
      setSelectedMemberId("");
      setCreateNewMember(false);
      setNewMemberNickname("");
    } finally {
      isSubmittingRef.current = false;
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6" id="slip-uploader-section">
      <h2 className="text-lg font-sans font-bold text-slate-100 flex items-center gap-2 mb-4">
        <UploadCloud className="w-5 h-5 text-emerald-400" /> อัปโหลดสลิปธนาคาร (AI สแกนอัตโนมัติ)
      </h2>

      <AnimatePresence mode="wait">
        {/* Loading Screen */}
        {loading && (
          <motion.div
            key="loading"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex flex-col items-center justify-center py-12 px-4 bg-slate-800/20 border border-dashed border-slate-700 rounded-2xl min-h-[220px]"
          >
            <Loader2 className="w-10 h-10 text-emerald-400 animate-spin mb-4" />
            <p className="text-sm text-slate-200 font-medium font-sans animate-pulse">{loadingStep}</p>
            <p className="text-xs text-slate-500 font-sans mt-1">ระบบวิเคราะห์: เซิร์ฟเวอร์หลัก (QR + OCR + AI สแกนสลิปอัตโนมัติ)</p>
          </motion.div>
        )}

        {/* Upload Slot */}
        {!loading && !parsedResult && !successInfo && (
          <motion.div
            key="upload"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center py-10 px-6 border-2 border-dashed rounded-2xl cursor-pointer transition-all duration-200 min-h-[220px] ${
              isDragOver
                ? "border-emerald-400 bg-emerald-500/5 text-emerald-300"
                : "border-slate-700/80 bg-slate-800/10 hover:bg-slate-800/20 text-slate-400"
            }`}
            id="drag-drop-zone"
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept="*/*"
              className="hidden"
            />
            <input
              type="file"
              ref={cameraInputRef}
              onChange={handleFileChange}
              accept="image/*"
              capture="environment"
              className="hidden"
            />
            <UploadCloud className={`w-12 h-12 mb-2 transition ${isDragOver ? "text-emerald-400 scale-110 animate-bounce" : "text-slate-500"}`} />
            <p className="text-sm font-semibold text-slate-200 font-sans text-center">
              ลากและวางไฟล์สลิปที่นี่ หรือคลิกเพื่อเลือกไฟล์
            </p>
            <p className="text-xs text-slate-500 font-sans text-center mt-1.5 max-w-md">
              รองรับไฟล์ทุกรูปแบบ (รูปภาพสลิป, HEIC, PDF, ไฟล์ข้อความ) ระบบจะสแกน ชื่อ ยอดโอน วันเวลา และจับคู่กับเพื่อนโดยอัตโนมัติ
            </p>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                cameraInputRef.current?.click();
              }}
              className="mt-3.5 px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-md active:scale-95"
            >
              <span>📷</span> ถ่ายรูปสลิปจากกล้องโดยตรง
            </button>

            {error && (
              <div className="mt-4 p-4 bg-slate-950/80 border border-rose-500/20 rounded-xl space-y-3 w-full text-left" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-start gap-2 text-xs font-sans text-rose-400">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-400 animate-pulse" />
                  <div className="space-y-1">
                    <span className="font-bold block">เกิดข้อผิดพลาดในการวิเคราะห์สลิป:</span>
                    <span className="text-slate-400 leading-relaxed block">{error}</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-2.5 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      // Allow manual entry bypass on error
                      setParsedResult({
                        senderName: "",
                        amount: 0,
                        date: getBangkokDateString(),
                        time: getBangkokTimeString(),
                        bank: "โอนเงินผ่านระบบธนาคาร",
                        isSuccess: true,
                      });
                      setError(null);
                    }}
                    className="flex-1 px-3 py-2 bg-slate-800 hover:bg-slate-700/80 border border-slate-700 text-slate-200 hover:text-slate-100 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    <FileText className="w-3.5 h-3.5 text-emerald-400" /> กรอกข้อมูลสลิปเอง (Manual)
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setError(null);
                    }}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-slate-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> ลองใหม่
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        )}

        {/* Auto-Success Notification Screen */}
        {!loading && successInfo && (
          <motion.div
            key="success"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            className="bg-emerald-500/5 border border-emerald-500/20 rounded-2xl p-5 text-center flex flex-col items-center justify-center min-h-[220px]"
            id="upload-success-panel"
          >
            <div className="w-12 h-12 bg-emerald-500/10 text-emerald-400 rounded-full flex items-center justify-center border border-emerald-500/20 mb-3 animate-bounce">
              <Check className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-emerald-400 font-sans mb-1">
              ตรวจสอบและเพิ่มยอดเงินสำเร็จ! 🎉
            </h3>
            <p className="text-xs text-slate-300 font-sans mb-4 max-w-xs leading-relaxed">
              สแกนสลิปโอนเงินและบันทึกยอดของ <strong className="text-emerald-300">{successInfo.nickname}</strong> เรียบร้อยแล้วโดยอัตโนมัติ
            </p>

            <div className="bg-slate-950/60 rounded-2xl px-4 py-3 border border-slate-800 text-left w-full max-w-xs space-y-1.5 mb-4 font-sans shadow-inner">
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">ชื่อจริงผู้โอน:</span>
                <span className="text-slate-200 font-medium truncate max-w-[150px]">{successInfo.senderName}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">ยอดเงินโอน:</span>
                <span className="text-emerald-400 font-bold font-mono">฿{successInfo.amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">ช่องทาง/ธนาคาร:</span>
                <span className="text-slate-300">{successInfo.bank}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">วันเวลาที่โอน:</span>
                <span className="text-slate-400 font-mono text-[10px]">{successInfo.date} {successInfo.time}</span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">ระบบที่สแกน:</span>
                <span className="text-emerald-400/95 font-medium">{successInfo.method || "Gemini AI"}</span>
              </div>
              {successInfo.isNew && (
                <div className="text-[10px] text-amber-400 font-sans pt-1.5 border-t border-slate-800/80 mt-1.5 flex items-center gap-1">
                  ✨ ระบบสร้างและจำชื่อเล่นใหม่: <strong className="text-slate-100">{successInfo.nickname}</strong>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setSuccessInfo(null)}
                className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-xl transition focus:outline-none shadow-md shadow-emerald-950/20 cursor-pointer"
              >
                ตกลง (อัปโหลดใบต่อไป)
              </button>
              {onViewTransactions && (
                <button
                  type="button"
                  onClick={() => {
                    setSuccessInfo(null);
                    onViewTransactions();
                  }}
                  className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-emerald-400 hover:text-emerald-300 font-bold text-xs rounded-xl border border-slate-700 transition focus:outline-none cursor-pointer flex items-center gap-1.5"
                >
                  <span>🧾 ไปดูหน้าประวัติการโอน</span>
                </button>
              )}
            </div>
          </motion.div>
        )}

        {/* Parsing Confirm Form */}
        {!loading && parsedResult && (
          <motion.div
            key="confirm"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            className="bg-slate-800/40 border border-slate-800 rounded-2xl p-5"
            id="parsed-confirm-panel"
          >
            <div className="flex justify-between items-center pb-3 border-b border-slate-800 mb-4">
              <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20 flex items-center gap-1.5">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                สแกนสำเร็จด้วย {parsedResult.method || "QR + OCR (Script)"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setParsedResult(null);
                  setSlipImageBase64(null);
                }}
                className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1 font-sans cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> อัปสลิปใหม่
              </button>
            </div>

            {(parsedResult.qrPayload || parsedResult.ref || typeof parsedResult.confidence === "number") && (
              <div className="mb-4 px-3 py-2 bg-slate-900/70 border border-slate-700/70 rounded-xl flex flex-wrap items-center justify-between gap-2 text-[11px] font-sans">
                <div className="flex items-center gap-2 text-slate-300 min-w-0">
                  {parsedResult.qrPayload && (
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 font-semibold border border-emerald-500/20">
                      QR ตรวจพบ
                    </span>
                  )}
                  {parsedResult.ref && (
                    <span className="font-mono text-slate-300 truncate">
                      อ้างอิง: <strong className="text-slate-100">{parsedResult.ref}</strong>
                    </span>
                  )}
                </div>
                {typeof parsedResult.confidence === "number" && parsedResult.confidence > 0 && (
                  <span className="text-slate-400 font-mono">
                    OCR: {parsedResult.confidence}%
                  </span>
                )}
              </div>
            )}

            <form onSubmit={handleConfirmSubmit} className="space-y-4">
              {!parsedResult.isSuccess && (
                <div className="bg-amber-500/10 border border-amber-500/20 text-amber-400 p-3 rounded-xl flex items-start gap-2.5 text-xs">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold block mb-0.5">โปรดตรวจสอบรายละเอียดสลิป:</span>
                    <span className="text-slate-300">ระบบตรวจไม่พบข้อความโอนเงินสำเร็จหรืออาจไม่ใช่ไฟล์ภาพสลิปที่สมบูรณ์ กรุณาตรวจสอบยอดเงินและชื่อผู้โอนให้มั่นใจก่อนกดบันทึก</span>
                  </div>
                </div>
              )}
              {duplicateTxMatch && (
                <div className="bg-rose-500/10 border border-rose-500/30 text-rose-300 p-3 rounded-xl flex items-start gap-2.5 text-xs">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-400" />
                  <div>
                    <span className="font-bold block mb-0.5">⚠️ พบรายการยอดเดียวกันที่บันทึกไว้แล้ว!</span>
                    <span className="text-slate-300">
                      สมาชิกคนนี้มีรายการ ฿{duplicateTxMatch.amount.toLocaleString("th-TH")} วันที่ {duplicateTxMatch.date} เวลา {duplicateTxMatch.time} อยู่ในระบบแล้ว กรุณาตรวจสอบว่าไม่ใช่สลิปซ้ำก่อนกดยืนยัน
                    </span>
                  </div>
                </div>
              )}
              {/* Row 1: Amount & Bank */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] text-slate-400 font-sans mb-1">ยอดเงินตามสลิป (บาท)</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={parsedResult.amount || ""}
                    onChange={(e) => setParsedResult({ ...parsedResult, amount: Number(e.target.value) })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-sm font-mono text-emerald-400 font-semibold focus:outline-none focus:border-emerald-500 transition"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 font-sans mb-1">ธนาคาร</label>
                  <input
                    type="text"
                    required
                    value={parsedResult.bank || ""}
                    onChange={(e) => setParsedResult({ ...parsedResult, bank: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                  />
                </div>
              </div>

              {/* Row 2: Date & Time */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] text-slate-400 font-sans mb-1">วันที่โอน (ค.ศ.)</label>
                  <input
                    type="date"
                    required
                    value={parsedResult.date || ""}
                    onChange={(e) => setParsedResult({ ...parsedResult, date: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-sm font-mono text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 font-sans mb-1">เวลาที่โอน</label>
                  <input
                    type="text"
                    required
                    placeholder="เช่น 14:30"
                    value={parsedResult.time || ""}
                    onChange={(e) => setParsedResult({ ...parsedResult, time: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-sm font-mono text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                  />
                </div>
              </div>

              {/* Row 3: Parsed Sender Name (Real Name) */}
              <div>
                <label className="block text-[11px] text-slate-400 font-sans mb-1">ชื่อผู้โอน (จากสลิป)</label>
                <input
                  type="text"
                  required
                  value={parsedResult.senderName || ""}
                  onChange={(e) => setParsedResult({ ...parsedResult, senderName: e.target.value })}
                  placeholder="ชื่อคนโอนเงินบนสลิป"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-sm font-sans text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                />
              </div>

              {/* Row 4: Member Mapping Dropdown */}
              <div className="border-t border-slate-800 pt-3">
                <label className="block text-xs font-semibold text-slate-300 font-sans mb-1.5">
                  จับคู่รายการนี้กับใคร?
                </label>
                <div className="flex flex-col gap-2">
                  <select
                    value={selectedMemberId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedMemberId(val);
                      if (val === "new") {
                        setCreateNewMember(true);
                      } else {
                        setCreateNewMember(false);
                      }
                    }}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-sm font-sans text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                    id="member-mapping-select"
                  >
                    <option value="" disabled>-- เลือกรายชื่อเพื่อน --</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.nickname ? `${m.nickname} (${m.name})` : m.name}
                      </option>
                    ))}
                    <option value="new">+ เพิ่มรายชื่อเพื่อนใหม่จากสลิปนี้</option>
                  </select>

                  {/* Optional Nickname for new member */}
                  {createNewMember && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      className="bg-slate-900/60 p-3 rounded-xl border border-slate-700/50 space-y-2 mt-1"
                    >
                      <p className="text-[10px] text-emerald-400 font-sans flex items-center gap-1">
                        <UserPlus className="w-3.5 h-3.5" /> ระบบจะจำชื่อจริงและชื่อเล่นเพื่อนคนนี้อัตโนมัติสำหรับการโอนครั้งถัดไป
                      </p>
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-0.5 font-sans">ชื่อเล่นเพื่อน</label>
                        <input
                          type="text"
                          required={createNewMember}
                          value={newMemberNickname}
                          onChange={(e) => setNewMemberNickname(e.target.value)}
                          placeholder="ชื่อเล่นเพื่อน เช่น โอม, สมชาย"
                          className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs font-sans text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                        />
                      </div>
                    </motion.div>
                  )}
                </div>
              </div>

              {/* Attached Slip Preview & Privacy Notice */}
              {slipImageBase64 && (
                <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 flex items-center gap-3">
                  <div className="w-12 h-14 bg-slate-900 rounded-lg overflow-hidden border border-slate-700/60 flex-shrink-0 flex items-center justify-center">
                    <img
                      src={slipImageBase64}
                      alt="ตัวอย่างสลิป"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="space-y-0.5 text-xs font-sans min-w-0">
                    <p className="font-semibold text-slate-200 flex items-center gap-1">
                      <span className="text-emerald-400">✓</span> แนบรูปภาพสลิปสำเร็จ
                    </p>
                    <p className="text-[11px] text-slate-400 leading-snug">
                      🔒 สลิปนี้จะถูกจัดเก็บอย่างปลอดภัย และ<strong className="text-amber-300">มีแค่หัวหน้ากลุ่มเท่านั้นที่สามารถเปิดดูได้</strong>
                    </p>
                  </div>
                </div>
              )}

              {/* Confirm Actions */}
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setParsedResult(null);
                    setSlipImageBase64(null);
                  }}
                  className="px-4 py-2 text-xs text-slate-400 hover:text-slate-200 font-medium font-sans cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl font-bold text-xs flex items-center gap-1 shadow-md font-sans transition cursor-pointer"
                  id="confirm-slip-btn"
                >
                  <Check className="w-4 h-4" /> ยืนยันบันทึกยอดเงิน
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
