export type LateFeeMode = "flat" | "progressive";
export type LateFeeUnit = "week" | "day";

export interface GroupRuleSnapshot {
  effectiveFrom: string; // ISO string: when this rule began taking effect
  targetAmountPerMember: number;
  lateFeePerWeek: number;
  lateFeeMode: LateFeeMode;
  lateFeeIncrement: number;
  lateFeeUnit: LateFeeUnit;
  lateFeeIncrementUnit?: LateFeeUnit;
  lateFeeDays?: number[]; // วันที่คิดค่าปรับ (0=อา., 1=จ., 2=อ., 3=พ., 4=พฤ., 5=ศ., 6=ส.)
}

export interface Group {
  id: string;
  name: string;
  targetAmountPerMember: number;
  lateFeePerWeek?: number; // ค่าปรับจ่ายล่าช้าเริ่มต้น (บาท / รอบ)
  lateFeeMode?: LateFeeMode; // รูปแบบค่าปรับ: flat = คงที่, progressive = บวกเพิ่มเมื่อยังไม่จ่าย
  lateFeeIncrement?: number; // จำนวนเงินที่บวกเพิ่มจากค่าปรับเดิมในรอบถัดไป (บาท)
  lateFeeUnit?: LateFeeUnit; // หน่วยรอบแรกของค่าปรับ: week = รายสัปดาห์, day = รายวัน
  lateFeeIncrementUnit?: LateFeeUnit; // หน่วยรอบคูณไปเรื่อยๆ (progressive): week = รายสัปดาห์, day = รายวัน
  lateFeeDays?: number[]; // วันที่คิดค่าปรับ (0=อา., 1=จ., 2=อ., 3=พ., 4=พฤ., 5=ศ., 6=ส.)
  lateFeeEffectiveFrom?: string; // วันที่เริ่มใช้กฎค่าปรับใหม่ (ISO) เพื่อไม่ให้ย้อนหลังไปคูณสัปดาห์เก่า
  ruleHistory?: GroupRuleSnapshot[]; // ประวัติกฎเป้าหมาย/ค่าปรับตามช่วงเวลา เพื่อไม่ให้แก้ไขย้อนหลัง
  lateFeeNote?: string; // เงื่อนไข/คำอธิบายค่าปรับจ่ายช้า
  description?: string;
  passcode?: string; // Optional passcode to join and see the group
  leaderPasscode?: string; // รหัสผ่านสำหรับเพิ่ม/เป็นหัวหน้ากลุ่มร่วม
  coLeaders?: string[]; // รายชื่อหัวหน้ากลุ่มร่วม
  createdAt: string;
  // Discord Webhook 1: แจ้งเตือนสลิป & ธุรกรรม
  discordWebhookUrl?: string;
  discordWebhookEnabled?: boolean;
  discordNotifyOnSlip?: boolean;
  discordNotifyOnManualTx?: boolean;
  discordSendSlipImage?: boolean; // ส่งรูปภาพสลิปแนบไปด้วยใน Discord Webhook
  // Discord Webhook 2: แจ้งเตือนรายชื่อยอดค้าง (Overdue Balances)
  discordOverdueWebhookUrl?: string;
  discordOverdueWebhookEnabled?: boolean;
  discordOverdueMentionText?: string; // เช่น @everyone หรือ @here
  discordOverdueNotifyOnTransfer?: boolean; // แจ้งเตือนอัปเดตยอดค้างทันทีเมื่อมีคนโอนเงินเข้า
  discordOverdueAutoSchedule?: boolean; // ส่งอัตโนมัติตามรอบเวลาที่เลือก
  discordOverdueScheduleSlots?: string[]; // รายการรอบเวลาทุกๆ ชั่วโมงที่เลือกให้ส่ง เช่น ["08:00", "12:00", "15:00", "18:00"]
  discordLastAutoOverdueBroadcast?: string; // วันที่และเวลาที่ส่งอัตโนมัติล่าสุด (ISO)
  discordLastAutoOverdueSlot?: string; // รอบเวลาล่าสุดที่ส่ง เช่น 08:00, 12:00
  discordSentSlotsToday?: string[]; // รายการรอบเวลาที่ส่งสำเร็จแล้วในวันนี้ เช่น ["2026-09-22_06:00", "2026-09-22_09:00"]
  lastAutoOverdueSlotKey?: string; // คีย์รอบเวลาล่าสุด เช่น 2026-09-22_11:30
  // Discord Bot integration
  discordBotToken?: string;
  discordBotEnabled?: boolean;
  discordChannelId?: string;
}

export interface Member {
  id: string;
  groupId: string;
  name: string; // Real or full name used on bank transfers
  nickname: string; // Friendly name for group tracking
  createdAt: string;
  initialCarryover?: number; // ยอดค้าง/ยอดสมทบยกมาตั้งต้น (ติดลบคือค้างจ่าย บวกคือจ่ายเกินทบมา)
  customLateFee?: number; // ค่าปรับเฉพาะบุคคล (0 = ไม่ปรับ หรือกำหนดตัวเลขที่ต้องการ)
  manualFine?: number; // ค่าปรับที่แอดมินสั่งปรับทันทีในสัปดาห์ปัจจุบัน (บาท - ปรับได้เลยไม่ต้องรอ)
  discordUserId?: string; // รหัส Discord User ID สำหรับแท็ก <@userId>
  discordUsername?: string; // ชื่อบัญชี Discord ของสมาชิก เช่น boy_123
}

export interface DeviceRecord {
  id: string;
  createdGroupIds?: string[];
  unlockedGroupIds?: string[];
  lastActiveGroupId?: string;
  profileNickname?: string;
  profileRealName?: string;
  profileEmoji?: string;
  profileMemberId?: string;
  updatedAt?: string;
}

export interface Transaction {
  id: string;
  groupId: string;
  memberId: string; // Linked member ID (or empty/unmatched string if not mapped yet)
  amount: number;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  bank: string;
  senderNameText: string; // The sender name string parsed from slip
  isAiParsed: boolean;
  notes?: string;
  createdAt: string;
  slipImageUrl?: string; // แนบรูปสลิปโอนเงิน (ดูได้เฉพาะหัวหน้ากลุ่ม)
}

export interface ParsedSlipResult {
  senderName: string;
  amount: number;
  date: string;
  time: string;
  bank: string;
  isSuccess: boolean;
  method?: string;
  ref?: string;
  qrPayload?: string;
  confidence?: number;
}

