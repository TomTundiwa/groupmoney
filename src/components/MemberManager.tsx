import React, { useState } from "react";
import { GroupRuleSnapshot, LateFeeMode, LateFeeUnit, Member, Transaction } from "../types";
import { Users, Plus, Search, ChevronRight, UserCheck, AlertTriangle, Sparkles, Trash2, Lock, Edit2, Check, X, Calendar, Clock, Landmark, CreditCard, Info, Award, ArrowRightLeft, Coins, History, FileImage, BellRing, ShieldAlert, LayoutGrid, List, AppWindow } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { calculateMemberCarryover, formatLateFeeDaysText, formatLateFeeRuleText, MemberCarryoverResult, normalizeLateFeeDays, roundBaht, toAmount } from "../lib/carryover";
import SlipImageViewerModal from "./SlipImageViewerModal";

interface MemberManagerProps {
  members: Member[];
  transactions: Transaction[];
  targetAmountPerMember: number;
  lateFeePerWeek?: number;
  lateFeeMode?: LateFeeMode;
  lateFeeIncrement?: number;
  lateFeeUnit?: LateFeeUnit;
  lateFeeIncrementUnit?: LateFeeUnit;
  lateFeeDays?: number[];
  lateFeeEffectiveFrom?: string;
  ruleHistory?: GroupRuleSnapshot[];
  lateFeeNote?: string;
  groupCreatedAt: string;
  onAddMember: (name: string, nickname: string) => void;
  onDeleteMember: (id: string) => void;
  onEditMember?: (
    id: string,
    name: string,
    nickname: string,
    newTotalPaid?: number,
    initialCarryover?: number,
    customLateFee?: number,
    discordUserId?: string,
    discordUsername?: string
  ) => void;
  onUpdateMemberCustomLateFee?: (memberId: string, customLateFee: number | undefined) => Promise<void> | void;
  onUpdateLateFee?: (lateFeePerWeek: number, lateFeeNote: string) => void;
  onOpenGroupSettings?: () => void;
  onRequestEditGroupTotal?: () => void;
  onBroadcastOverdueToDiscord?: () => void;
  hasOverdueWebhook?: boolean;
  isLeader?: boolean;
  isGlobalLeader?: boolean;
  profileMemberId?: string;
  profileEmoji?: string;
  profileNickname?: string;
}

export default function MemberManager({
  members,
  transactions,
  targetAmountPerMember,
  lateFeePerWeek = 0,
  lateFeeMode = "flat",
  lateFeeIncrement = 0,
  lateFeeUnit = "week",
  lateFeeIncrementUnit,
  lateFeeDays,
  lateFeeEffectiveFrom,
  ruleHistory,
  lateFeeNote = "",
  groupCreatedAt,
  onAddMember,
  onDeleteMember,
  onEditMember,
  onUpdateMemberCustomLateFee,
  onUpdateLateFee,
  onOpenGroupSettings,
  onRequestEditGroupTotal,
  onBroadcastOverdueToDiscord,
  hasOverdueWebhook = false,
  isLeader = false,
  isGlobalLeader = false,
  profileMemberId = "",
  profileEmoji = "🦊",
  profileNickname = "",
}: MemberManagerProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [nicknameInput, setNicknameInput] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<"default" | "unpaid" | "paid" | "alphabetical">("default");
  const [viewMode, setViewMode] = useState<"window" | "list">(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("slipbuddy_member_view_mode");
      if (saved === "window" || saved === "list") return saved;
    }
    return "window";
  });

  const handleSetViewMode = (mode: "window" | "list") => {
    setViewMode(mode);
    if (typeof window !== "undefined") {
      localStorage.setItem("slipbuddy_member_view_mode", mode);
    }
  };
  const [selectedSlipTx, setSelectedSlipTx] = useState<Transaction | null>(null);

  // Edit States
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editNickname, setEditNickname] = useState("");
  const [editTotalPaid, setEditTotalPaid] = useState<number | string>(0);
  const [editInitialCarryover, setEditInitialCarryover] = useState<number | string>(0);
  const [editCustomLateFee, setEditCustomLateFee] = useState<number | string>("");
  const [editDiscordUserId, setEditDiscordUserId] = useState("");
  const [editDiscordUsername, setEditDiscordUsername] = useState("");

  const handleStartEdit = (m: any) => {
    setEditingId(m.id);
    setEditName(m.name);
    setEditNickname(m.nickname);
    setEditTotalPaid(m.totalPaid ?? 0);
    setEditInitialCarryover(m.initialCarryover ?? 0);
    setEditCustomLateFee(m.customLateFee !== undefined && m.customLateFee !== null ? m.customLateFee : "");
    setEditDiscordUserId(m.discordUserId || "");
    setEditDiscordUsername(m.discordUsername || "");
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditName("");
    setEditNickname("");
    setEditTotalPaid(0);
    setEditInitialCarryover(0);
    setEditCustomLateFee("");
    setEditDiscordUserId("");
    setEditDiscordUsername("");
  };

  const handleSaveEdit = (id: string) => {
    if (!editNickname.trim()) return;
    if (onEditMember) {
      const parsedAmount =
        editTotalPaid === "" ? NaN : typeof editTotalPaid === "string" ? parseFloat(editTotalPaid) : editTotalPaid;
      const parsedCarryover =
        editInitialCarryover === "" ? NaN : typeof editInitialCarryover === "string" ? parseFloat(editInitialCarryover) : editInitialCarryover;
      const parsedLateFee =
        editCustomLateFee === "" ? undefined : typeof editCustomLateFee === "string" ? parseFloat(editCustomLateFee) : editCustomLateFee;
      onEditMember(
        id,
        editName.trim() || editNickname.trim(),
        editNickname.trim(),
        Number.isFinite(parsedAmount) ? roundBaht(parsedAmount) : undefined,
        Number.isFinite(parsedCarryover) ? roundBaht(parsedCarryover) : undefined,
        parsedLateFee !== undefined && Number.isFinite(parsedLateFee) ? Math.max(0, roundBaht(parsedLateFee)) : undefined,
        editDiscordUserId,
        editDiscordUsername
      );
    }
    handleCancelEdit();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameInput.trim()) return;
    onAddMember(nameInput.trim(), nicknameInput.trim() || nameInput.trim());
    setNameInput("");
    setNicknameInput("");
    setShowAddForm(false);
  };

  const effectiveIncrementUnit: LateFeeUnit =
    lateFeeIncrementUnit === "day" || lateFeeIncrementUnit === "week" ? lateFeeIncrementUnit : lateFeeUnit;
  const effectiveLateFeeDays = normalizeLateFeeDays(
    lateFeeDays,
    lateFeeUnit,
    lateFeeMode === "progressive" ? effectiveIncrementUnit : undefined
  );
  const feeUnitLabel = lateFeeUnit === "day" ? "วัน" : "สัปดาห์";
  const lateFeeOptions = {
    mode: lateFeeMode,
    increment: lateFeeIncrement,
    unit: lateFeeUnit,
    incrementUnit: effectiveIncrementUnit,
    lateFeeDays: effectiveLateFeeDays,
    effectiveFrom: lateFeeEffectiveFrom,
    ruleHistory,
  };

  // Compute payment statistics for each member with weekly rollover/carryover
  const memberListWithStats = members.map((member) => {
    const carryoverResult = calculateMemberCarryover(
      member.id,
      transactions,
      targetAmountPerMember,
      groupCreatedAt,
      lateFeePerWeek,
      member.initialCarryover || 0,
      member.customLateFee,
      lateFeeOptions
    );
    const memberTxs = transactions.filter((t) => t.memberId === member.id);

    return {
      ...member,
      totalPaid: carryoverResult.totalPaidAllTime,
      isPaidFully: carryoverResult.currentWeekStatus.isPaidFully,
      isPartial: !carryoverResult.currentWeekStatus.isPaidFully && (carryoverResult.currentWeekStatus.available > 0 || carryoverResult.currentWeekStatus.rawPaidThisWeek > 0 || carryoverResult.currentWeekStatus.carriedIn !== 0),
      txCount: memberTxs.length,
      carryover: carryoverResult,
    };
  });

  // Calculate sum of all members' finances
  const totalAllMembersPaid = roundBaht(memberListWithStats.reduce((sum, m) => sum + toAmount(m.totalPaid), 0));
  const unlinkedPaid = roundBaht(
    transactions
      .filter((t) => !members.some((m) => m.id === t.memberId))
      .reduce((sum, t) => sum + toAmount(t.amount), 0)
  );
  const totalGroupPaid = roundBaht(totalAllMembersPaid + unlinkedPaid);
  const fullyPaidMembersCount = memberListWithStats.filter((m) => m.isPaidFully).length;
  const totalDeficitThisWeek = roundBaht(memberListWithStats.reduce((sum, m) => sum + toAmount(m.carryover.currentWeekStatus.deficit), 0));

  const filteredMembers = memberListWithStats.filter((m) => {
    const term = searchTerm.toLowerCase();
    return (
      m.name.toLowerCase().includes(term) ||
      m.nickname.toLowerCase().includes(term) ||
      (m.discordUsername && m.discordUsername.toLowerCase().includes(term))
    );
  });

  const sortedMembers = [...filteredMembers].sort((a, b) => {
    if (sortBy === "paid") {
      // Paid fully first
      if (a.isPaidFully && !b.isPaidFully) return -1;
      if (!a.isPaidFully && b.isPaidFully) return 1;
      // Partial vs Unpaid (Partial first)
      if (a.isPartial && !b.isPartial) return -1;
      if (!a.isPartial && b.isPartial) return 1;
      return 0;
    }
    if (sortBy === "unpaid") {
      // Unpaid / Not paid fully first (deficit first)
      if (!a.isPaidFully && b.isPaidFully) return -1;
      if (a.isPaidFully && !b.isPaidFully) return 1;
      // Completely Unpaid (not partial) first
      if (!a.isPartial && b.isPartial) return -1;
      if (a.isPartial && !b.isPartial) return 1;
      return 0;
    }
    if (sortBy === "alphabetical") {
      return a.nickname.localeCompare(b.nickname, "th");
    }
    return 0; // "default" preserves database / original group order
  });

  const selectedMember = memberListWithStats.find((m) => m.id === selectedMemberId);
  const selectedMemberTxs = selectedMember
    ? transactions.filter((t) => t.memberId === selectedMember.id)
    : [];

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6" id="member-manager-section">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-800 pb-4 mb-4 gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Users className="w-5 h-5 text-emerald-400" />
          <h2 className="text-lg font-sans font-bold text-slate-100">สมาชิกกลุ่ม ({members.length})</h2>
          <span className="text-[10px] text-slate-400 bg-slate-800/80 px-2.5 py-0.5 rounded-full border border-slate-700/60 flex items-center gap-1 font-sans">
            <Clock className="w-3 h-3 text-emerald-400" /> รีเซ็ตทุกวันจันทร์ 00:00 น.
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isLeader && onBroadcastOverdueToDiscord && (
            <button
              type="button"
              onClick={onBroadcastOverdueToDiscord}
              className="text-xs font-semibold px-2.5 py-1.5 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 hover:border-rose-500/50 text-rose-300 hover:text-rose-200 rounded-xl transition cursor-pointer flex items-center gap-1.5 shadow-sm active:scale-98"
              title="ส่งการ์ดแจ้งเตือนรายชื่อสมาชิกที่ยังค้างชำระเข้า Discord ทันที"
            >
              <BellRing className="w-3.5 h-3.5 text-rose-400 animate-pulse" />
              <span className="hidden sm:inline">เตือนยอดค้าง Discord</span>
              <span className="sm:hidden">เตือนยอดค้าง</span>
            </button>
          )}
          {isLeader && (
            <button
              onClick={() => setShowAddForm(!showAddForm)}
              className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 focus:outline-none cursor-pointer px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 rounded-xl transition"
              id="toggle-add-member-btn"
            >
              <Plus className="w-4 h-4" /> เพิ่มรายชื่อเพื่อน
            </button>
          )}
        </div>
      </div>

      {/* Inline Add Member Form */}
      <AnimatePresence>
        {showAddForm && (
          <motion.form
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            onSubmit={handleSubmit}
            className="bg-slate-800/30 border border-slate-850 p-4 rounded-2xl mb-4 space-y-3 overflow-hidden"
          >
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] text-slate-400 mb-1 font-sans">ชื่อเล่น (ใช้ในก๊วน)</label>
                <input
                  type="text"
                  required
                  value={nicknameInput}
                  onChange={(e) => setNicknameInput(e.target.value)}
                  placeholder="เช่น พี่ป๊อบ, น้องโอม"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                />
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-1 font-sans">ชื่อจริง (เพื่อเช็คกับสลิป)</label>
                <input
                  type="text"
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="เช่น สมชาย ดีมาก"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-emerald-500 transition"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 text-xs font-sans">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="px-3 py-1.5 text-slate-400 hover:text-slate-200"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-lg transition"
              >
                บันทึกรายชื่อ
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>


      {/* Concise Late Fee Rule Banner */}
      {lateFeePerWeek > 0 && (
        <div className="mb-3.5 bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs py-2.5 px-3.5 rounded-xl flex items-center justify-between gap-2 font-sans flex-wrap">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>
              {formatLateFeeRuleText(lateFeePerWeek, lateFeeOptions)}
              <span className="text-slate-400 ml-1.5">
                (
                {lateFeeMode === "progressive" && lateFeeUnit !== effectiveIncrementUnit
                  ? lateFeeUnit === "week"
                    ? `รอบแรกปรับ${formatLateFeeDaysText(effectiveLateFeeDays)} จากนั้นสัปดาห์ถัดไปคูณรายวันเริ่ม${formatLateFeeDaysText(effectiveLateFeeDays)}`
                    : `รอบแรกเริ่มรายวันตั้งแต่${formatLateFeeDaysText(effectiveLateFeeDays)} จากนั้นคูณรายสัปดาห์${formatLateFeeDaysText(effectiveLateFeeDays)}`
                  : lateFeeUnit === "day"
                  ? `เริ่มปรับรายวันตั้งแต่${formatLateFeeDaysText(effectiveLateFeeDays)} จนกว่าจะโอนครบ`
                  : `คิดค่าปรับ${formatLateFeeDaysText(effectiveLateFeeDays)} เวลา 00:00 น.`}
                )
              </span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            {lateFeeNote && (
              <span className="text-[11px] text-slate-400 italic">
                เงื่อนไข: {lateFeeNote}
              </span>
            )}
            {isLeader && onOpenGroupSettings && (
              <button
                type="button"
                onClick={onOpenGroupSettings}
                className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 px-2.5 py-1 rounded-lg transition cursor-pointer shrink-0"
              >
                ปรับแก้กฎค่าปรับ
              </button>
            )}
          </div>
        </div>
      )}

      {/* Search Input */}
      <div className="relative mb-3">
        <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-slate-500">
          <Search className="w-4 h-4" />
        </span>
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="ค้นหาชื่อเพื่อนหรือชื่อเล่น..."
          className="w-full pl-9 pr-4 py-2 bg-slate-800/40 border border-slate-700 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-emerald-500 transition"
        />
      </div>

      {/* Modern Sorting & View Options Segment Control */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-[11px] font-sans">
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/40 p-1.5 rounded-xl border border-slate-850">
          <span className="pl-1 mr-1 text-slate-500 font-medium">เรียงลำดับ:</span>
          <button
            type="button"
            onClick={() => setSortBy("default")}
            className={`px-2.5 py-1 rounded-lg transition-all duration-150 cursor-pointer ${
              sortBy === "default"
                ? "bg-slate-800 text-slate-100 font-semibold shadow-sm border border-slate-700"
                : "text-slate-400 border border-transparent hover:text-slate-200"
            }`}
          >
            ทั่วไป
          </button>
          <button
            type="button"
            onClick={() => setSortBy("unpaid")}
            className={`px-2.5 py-1 rounded-lg transition-all duration-150 cursor-pointer flex items-center gap-1 ${
              sortBy === "unpaid"
                ? "bg-amber-500/10 text-amber-400 font-semibold border border-amber-500/20"
                : "text-slate-400 border border-transparent hover:text-slate-200"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            ยังไม่จ่ายก่อน
          </button>
          <button
            type="button"
            onClick={() => setSortBy("paid")}
            className={`px-2.5 py-1 rounded-lg transition-all duration-150 cursor-pointer flex items-center gap-1 ${
              sortBy === "paid"
                ? "bg-emerald-500/10 text-emerald-400 font-semibold border border-emerald-500/20"
                : "text-slate-400 border border-transparent hover:text-slate-200"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            จ่ายแล้วก่อน
          </button>
          <button
            type="button"
            onClick={() => setSortBy("alphabetical")}
            className={`px-2.5 py-1 rounded-lg transition-all duration-150 cursor-pointer ${
              sortBy === "alphabetical"
                ? "bg-slate-800 text-slate-100 font-semibold shadow-sm border border-slate-700"
                : "text-slate-400 border border-transparent hover:text-slate-200"
            }`}
          >
            ก-ฮ
          </button>
        </div>

        {/* View Mode Switch: จัดเรียงแบบหน้าต่าง / แบบรายการ */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 bg-slate-950/60 p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => handleSetViewMode("window")}
              className={`px-2.5 py-1 rounded-lg transition flex items-center gap-1.5 font-bold cursor-pointer text-xs ${
                viewMode === "window"
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="จัดเรียงแบบหน้าต่าง (Window / Card Tiles)"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>แบบหน้าต่าง</span>
            </button>
            <button
              type="button"
              onClick={() => handleSetViewMode("list")}
              className={`px-2.5 py-1 rounded-lg transition flex items-center gap-1.5 font-bold cursor-pointer text-xs ${
                viewMode === "list"
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="จัดเรียงแบบรายการแถวเดี่ยว (List View)"
            >
              <List className="w-3.5 h-3.5" />
              <span>แบบรายการ</span>
            </button>
          </div>

          {/* Aggregate sum badge for all members */}
          {members.length > 0 && (
            <div
              className="hidden sm:flex items-center gap-2 text-[10px] font-mono text-slate-400 bg-slate-900/60 px-3 py-1.5 rounded-xl border border-slate-800"
              title={
                unlinkedPaid !== 0
                  ? `ยอดสมาชิก ฿${totalAllMembersPaid.toLocaleString("th-TH", { minimumFractionDigits: 2 })} + ปรับยอดเงินตอนนี้/ไม่ระบุชื่อ ฿${unlinkedPaid.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`
                  : "ยอดเงินตอนนี้ของกลุ่ม"
              }
            >
              <span>ยอดเงินตอนนี้:</span>
              <span className="text-emerald-400 font-bold">฿{totalGroupPaid.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
              {isLeader && onRequestEditGroupTotal && (
                <button
                  type="button"
                  onClick={onRequestEditGroupTotal}
                  className="p-1 text-slate-400 hover:text-emerald-300 hover:bg-emerald-500/15 rounded-md transition cursor-pointer"
                  title="แก้ไขยอดเงินตอนนี้"
                >
                  <Edit2 className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Member Items Grid/List */}
      {sortedMembers.length === 0 ? (
        <div className="text-center py-8 border border-dashed border-slate-800 rounded-2xl text-slate-500 text-xs">
          ยังไม่มีรายชื่อสมาชิกในกลุ่มนี้
        </div>
      ) : viewMode === "window" ? (
        /* Window / Card Grid View (จัดเรียงแบบหน้าต่าง) */
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[540px] overflow-y-auto pr-1" id="members-list">
          {sortedMembers.map((m) => (
            editingId === m.id ? (
              <div
                key={m.id}
                className="col-span-full flex flex-col gap-2 p-3.5 bg-slate-800/30 border border-emerald-500/40 rounded-2xl transition shadow-lg"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[9px] text-slate-400 mb-0.5">ชื่อเล่น</label>
                    <input
                      type="text"
                      value={editNickname}
                      onChange={(e) => setEditNickname(e.target.value)}
                      placeholder="ชื่อเล่น"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-slate-400 mb-0.5">ชื่อจริงสำหรับตรวจสอบสลิป</label>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder="ชื่อจริง (ใช้ตรวจสลิป)"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-emerald-400 font-semibold mb-0.5">ยอดเงินที่จ่ายแล้ว (฿)</label>
                    <input
                      type="number"
                      step="any"
                      value={editTotalPaid}
                      onChange={(e) => setEditTotalPaid(e.target.value)}
                      placeholder="ยอดโอนสะสม"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-emerald-500/50 rounded-lg text-xs text-emerald-400 font-mono focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-amber-400 font-semibold mb-0.5">ยอดค้างยกมาตั้งต้น (ติดลบ = ค้าง)</label>
                    <input
                      type="number"
                      step="any"
                      value={editInitialCarryover}
                      onChange={(e) => setEditInitialCarryover(e.target.value)}
                      placeholder="เช่น -50"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-amber-500/50 rounded-lg text-xs text-amber-300 font-mono focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-0.5">
                      <label className="block text-[9px] text-rose-400 font-semibold">ค่าปรับเฉพาะคน (฿/{feeUnitLabel})</label>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setEditCustomLateFee("")}
                          className="text-[8px] text-slate-400 hover:text-slate-200 underline cursor-pointer"
                        >
                          ตามก๊วน ({lateFeePerWeek}฿)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditCustomLateFee(0)}
                          className="text-[8px] text-teal-400 hover:text-teal-300 underline cursor-pointer"
                        >
                          0฿ ปลอดค่าปรับ
                        </button>
                      </div>
                    </div>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={editCustomLateFee}
                      onChange={(e) => setEditCustomLateFee(e.target.value)}
                      placeholder={`ค่าปรับเริ่มต้นก๊วน ฿${lateFeePerWeek}`}
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-rose-500/40 rounded-lg text-xs text-rose-300 font-mono focus:outline-none focus:border-rose-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-indigo-400 font-semibold mb-0.5">Discord User ID (สำหรับแท็กเตือน)</label>
                    <input
                      type="text"
                      value={editDiscordUserId}
                      onChange={(e) => setEditDiscordUserId(e.target.value)}
                      placeholder="เช่น 123456789012345678"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-indigo-500/40 rounded-lg text-xs text-indigo-300 font-mono focus:outline-none focus:border-indigo-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-indigo-400 font-semibold mb-0.5">Discord Username (ชื่อแสดงผล)</label>
                    <input
                      type="text"
                      value={editDiscordUsername}
                      onChange={(e) => setEditDiscordUsername(e.target.value)}
                      placeholder="เช่น somchai_ja"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-indigo-500/40 rounded-lg text-xs text-indigo-300 font-mono focus:outline-none focus:border-indigo-400"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-700/60 font-sans text-xs">
                  <button
                    type="button"
                    onClick={handleCancelEdit}
                    className="px-3 py-1 text-slate-400 hover:text-slate-200 transition cursor-pointer"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveEdit(m.id)}
                    className="px-4 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-lg font-bold transition cursor-pointer shadow-sm"
                  >
                    บันทึกข้อมูล
                  </button>
                </div>
              </div>
            ) : (
              /* Window Card Tile */
              <div
                key={m.id}
                onClick={() => setSelectedMemberId(m.id)}
                className={`bg-slate-900/95 border rounded-2xl p-3.5 transition-all duration-200 cursor-pointer flex flex-col justify-between group relative overflow-hidden shadow-md hover:shadow-xl ${
                  m.isPaidFully
                    ? "border-emerald-500/35 hover:border-emerald-500/70 bg-gradient-to-b from-slate-900 via-slate-900 to-emerald-950/25 hover:shadow-emerald-950/30"
                    : m.carryover.currentWeekStatus.lateFeeThisWeek > 0
                    ? "border-rose-500/35 hover:border-rose-500/70 bg-gradient-to-b from-slate-900 via-slate-900 to-rose-950/25 hover:shadow-rose-950/30"
                    : "border-slate-800 hover:border-slate-700 hover:shadow-slate-900/60"
                }`}
                title="คลิกเพื่อดูหน้าต่างข้อมูลสมาชิกและประวัติการโอนอย่างละเอียด"
              >
                {/* Window Title Bar */}
                <div className="flex items-center justify-between pb-2 border-b border-slate-800/80 mb-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-rose-500/60 group-hover:bg-rose-500 transition-colors" />
                    <span className="w-2 h-2 rounded-full bg-amber-500/60 group-hover:bg-amber-500 transition-colors" />
                    <span className="w-2 h-2 rounded-full bg-emerald-500/60 group-hover:bg-emerald-500 transition-colors" />
                    <span className="text-[10px] font-mono text-slate-500 ml-1">#member-{m.id.slice(-4)}</span>
                  </div>

                  {/* Status Pill in Window Header */}
                  {m.isPaidFully ? (
                    <span className="text-[9px] font-sans font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full flex items-center gap-0.5 shrink-0">
                      <UserCheck className="w-3 h-3" /> ครบถ้วน
                    </span>
                  ) : m.carryover.currentWeekStatus.lateFeeThisWeek > 0 ? (
                    <span className="text-[9px] font-sans font-bold text-rose-400 bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 rounded-full flex items-center gap-0.5 shrink-0">
                      <AlertTriangle className="w-3 h-3 text-rose-400" /> ค้าง + ปรับ
                    </span>
                  ) : (
                    <span className="text-[9px] font-sans font-bold text-amber-400 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full flex items-center gap-0.5 shrink-0">
                      <AlertTriangle className="w-3 h-3" /> ค้างชำระ
                    </span>
                  )}
                </div>

                {/* Window Body: Member Info */}
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`w-10 h-10 rounded-2xl flex items-center justify-center font-bold font-sans text-sm flex-shrink-0 transition-all group-hover:scale-105 shadow-inner ${
                        m.isPaidFully
                          ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shadow-emerald-950/40"
                          : m.carryover.currentWeekStatus.lateFeeThisWeek > 0
                          ? "bg-rose-500/15 text-rose-400 border border-rose-500/30 shadow-rose-950/40"
                          : "bg-slate-800 text-slate-300 border border-slate-700 shadow-slate-950/40"
                      }`}
                    >
                      {m.id === profileMemberId ? (profileEmoji || "🦊") : m.nickname.charAt(0).toUpperCase()}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-sm font-bold text-slate-100 truncate group-hover:text-emerald-400 transition">
                          {m.nickname}
                        </p>
                        {m.id === profileMemberId && (
                          <span className="text-[9px] font-sans font-semibold text-teal-400 bg-teal-500/10 border border-teal-500/25 px-1.5 py-0.2 rounded shrink-0">
                            คุณ
                          </span>
                        )}
                        {m.discordUserId && (
                          <span className="text-[9px] font-sans text-indigo-300 bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.2 rounded shrink-0 flex items-center gap-0.5">
                            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                            @{m.discordUsername || "Discord"}
                          </span>
                        )}
                      </div>
                      {m.name !== m.nickname && (
                        <p className="text-[10px] text-slate-400 truncate">{m.name}</p>
                      )}
                    </div>

                    {isLeader && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStartEdit(m);
                        }}
                        className="p-1.5 text-slate-500 hover:text-emerald-400 rounded-lg hover:bg-slate-800 transition cursor-pointer shrink-0"
                        title="แก้ไขข้อมูลสมาชิก"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Financial Progress Box */}
                  <div className="bg-slate-950/60 p-2.5 rounded-xl border border-slate-800/80 space-y-1.5">
                    {m.carryover.currentWeekStatus.carriedIn < 0 ? (
                      <div className="flex items-center justify-between text-[11px] font-mono">
                        <span className="text-slate-400 font-sans">โอนสัปดาห์นี้:</span>
                        <span className={`font-bold ${m.isPaidFully ? "text-emerald-400" : "text-slate-200"}`}>
                          ฿{m.carryover.currentWeekStatus.rawPaidThisWeek.toLocaleString("th-TH")} / ฿{targetAmountPerMember.toLocaleString("th-TH")}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between text-[11px] font-mono">
                        <span className="text-slate-400 font-sans">สัปดาห์นี้:</span>
                        <span className={`font-bold ${m.isPaidFully ? "text-emerald-400" : "text-amber-300"}`}>
                          ฿{m.carryover.currentWeekStatus.available.toLocaleString("th-TH")} / ฿{targetAmountPerMember.toLocaleString("th-TH")}
                        </span>
                      </div>
                    )}

                    {/* Progress Bar */}
                    <div className="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 rounded-full ${
                          m.isPaidFully
                            ? "bg-emerald-400"
                            : m.carryover.currentWeekStatus.available > 0 || m.carryover.currentWeekStatus.rawPaidThisWeek > 0
                            ? "bg-amber-400"
                            : "bg-slate-700"
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(0, (m.carryover.currentWeekStatus.available / (targetAmountPerMember || 1)) * 100))}%`,
                        }}
                      />
                    </div>

                    {m.carryover.currentWeekStatus.carriedIn > 0 && (
                      <div className="flex items-center justify-between text-[9px] text-emerald-400/90 font-sans pt-0.5">
                        <span>โอนจริง ฿{m.carryover.currentWeekStatus.rawPaidThisWeek.toLocaleString("th-TH")} + ทบมา:</span>
                        <span className="font-mono">+฿{m.carryover.currentWeekStatus.carriedIn.toLocaleString("th-TH")}</span>
                      </div>
                    )}

                    {m.carryover.currentWeekStatus.carriedIn < 0 && !m.isPaidFully && (
                      <div className="flex items-center justify-between text-[9px] text-slate-400 font-sans pt-0.5">
                        <span>ค้างยกมาจากสัปดาห์ก่อน:</span>
                        <span className="font-mono text-rose-300">฿{Math.abs(m.carryover.currentWeekStatus.carriedIn).toLocaleString("th-TH")}</span>
                      </div>
                    )}

                    {/* Overdue / Fine detail text */}
                    {m.carryover.currentWeekStatus.lateFeeThisWeek > 0 && !m.isPaidFully ? (
                      <div className="space-y-0.5 pt-0.5">
                        <div className="flex items-center justify-between text-[10px] text-rose-300 font-sans">
                          <span>ค้างจ่ายรวมค่าปรับ:</span>
                          <span className="font-bold text-rose-400 font-mono">
                            ฿{m.carryover.currentWeekStatus.deficit.toLocaleString("th-TH")}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[9px] text-rose-300/80 font-sans">
                          <span>รวมค่าปรับรอบนี้:</span>
                          <span className="font-mono">+฿{m.carryover.currentWeekStatus.lateFeeThisWeek.toLocaleString("th-TH")}</span>
                        </div>
                      </div>
                    ) : !m.isPaidFully ? (
                      <div className="flex items-center justify-between text-[10px] text-amber-300 font-sans pt-0.5">
                        <span>ยอดค้างสุทธิ:</span>
                        <span className="font-bold font-mono">
                          ฿{m.carryover.currentWeekStatus.deficit.toLocaleString("th-TH")}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Badges: Custom Late Fee & Cumulative Paid */}
                  <div className="flex items-center justify-between gap-1 text-[10px] pt-0.5 flex-wrap">
                    <span className="text-slate-400 font-mono">
                      สะสม: <strong className="text-slate-200">฿{m.totalPaid.toLocaleString("th-TH")}</strong>
                    </span>

                    {m.customLateFee === 0 ? (
                      <span className="text-[9px] text-teal-400 bg-teal-500/10 border border-teal-500/25 px-1.5 py-0.5 rounded font-medium">
                        🛡️ ปลอดค่าปรับ
                      </span>
                    ) : m.customLateFee !== undefined && m.customLateFee > 0 ? (
                      <span className="text-[9px] text-rose-400 bg-rose-500/10 border border-rose-500/25 px-1.5 py-0.5 rounded font-medium">
                        ⚡ ปรับ ฿{m.customLateFee}
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Window Footer: Action hint */}
                <div className="mt-3 pt-2 border-t border-slate-800/60 flex items-center justify-between text-[10px] text-slate-500 font-sans group-hover:text-emerald-400 transition-colors">
                  <span>ดูหน้าต่างข้อมูล & ประวัติสลิป</span>
                  <ChevronRight className="w-3.5 h-3.5 transform group-hover:translate-x-0.5 transition-transform" />
                </div>
              </div>
            )
          ))}
        </div>
      ) : (
        <div className="space-y-2 max-h-96 overflow-y-auto pr-1" id="members-list">
          {sortedMembers.map((m) => (
            editingId === m.id ? (
              <div
                key={m.id}
                className="flex flex-col gap-2 p-3 bg-slate-800/20 border border-emerald-500/30 rounded-2xl transition"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[9px] text-slate-400 mb-0.5">ชื่อเล่น</label>
                    <input
                      type="text"
                      value={editNickname}
                      onChange={(e) => setEditNickname(e.target.value)}
                      placeholder="ชื่อเล่น"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-slate-400 mb-0.5">ชื่อจริงสำหรับตรวจสอบสลิป</label>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder="ชื่อจริง (ใช้ตรวจสลิป)"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-emerald-400 font-semibold mb-0.5">ยอดเงินที่จ่ายแล้ว (฿)</label>
                    <input
                      type="number"
                      step="any"
                      value={editTotalPaid}
                      onChange={(e) => setEditTotalPaid(e.target.value)}
                      placeholder="ยอดโอนสะสม"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-emerald-500/50 rounded-lg text-xs text-emerald-400 font-mono focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] text-amber-400 font-semibold mb-0.5">ยอดค้างยกมาตั้งต้น (ติดลบ = ค้าง)</label>
                    <input
                      type="number"
                      step="any"
                      value={editInitialCarryover}
                      onChange={(e) => setEditInitialCarryover(e.target.value)}
                      placeholder="เช่น -50"
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-amber-500/50 rounded-lg text-xs text-amber-300 font-mono focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-0.5">
                      <label className="block text-[9px] text-rose-400 font-semibold">ค่าปรับเฉพาะคน (฿/{feeUnitLabel})</label>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setEditCustomLateFee("")}
                          className="text-[8px] text-slate-400 hover:text-slate-200 bg-slate-800 px-1 rounded"
                          title="ใช้ตามค่าปรับของกลุ่ม"
                        >
                          ตามกลุ่ม ({lateFeePerWeek}฿)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditCustomLateFee(0)}
                          className="text-[8px] text-teal-400 hover:text-teal-300 bg-teal-950/60 border border-teal-500/30 px-1 rounded"
                          title="ยกเว้นค่าปรับสำหรับคนนี้"
                        >
                          ปลอดค่าปรับ (0฿)
                        </button>
                      </div>
                    </div>
                    <input
                      type="number"
                      step="any"
                      value={editCustomLateFee}
                      onChange={(e) => setEditCustomLateFee(e.target.value)}
                      placeholder={`เว้นว่าง = ใช้ค่าปรับกลุ่ม (${lateFeePerWeek}฿)`}
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-rose-500/50 rounded-lg text-xs text-rose-300 font-mono focus:outline-none focus:border-rose-500"
                    />
                  </div>
                  <div className="sm:col-span-2 md:col-span-3 pt-1 border-t border-slate-700/40">
                    <label className="block text-[9px] text-indigo-300 font-semibold mb-1 flex items-center gap-1">
                      <span>🔗 ผูกบัญชี Discord ของคนนี้ (ไม่บังคับ - หรือให้เพื่อนพิมพ์ !ผูก ใน Discord)</span>
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={editDiscordUserId}
                        onChange={(e) => setEditDiscordUserId(e.target.value)}
                        placeholder="Discord User ID (เช่น 123456789012345678)"
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-indigo-500/40 rounded-lg text-xs text-indigo-200 font-mono focus:outline-none focus:border-indigo-400"
                      />
                      <input
                        type="text"
                        value={editDiscordUsername}
                        onChange={(e) => setEditDiscordUsername(e.target.value)}
                        placeholder="Discord Username (เช่น somchai_123)"
                        className="w-full px-2.5 py-1.5 bg-slate-900 border border-indigo-500/40 rounded-lg text-xs text-indigo-200 font-sans focus:outline-none focus:border-indigo-400"
                      />
                    </div>
                  </div>
                </div>
                <div className="flex justify-end gap-1.5 pt-1">
                  <button
                    onClick={handleCancelEdit}
                    className="p-1 px-2 text-slate-400 hover:text-slate-200 text-[10px] font-medium flex items-center gap-1 rounded hover:bg-slate-700/50 transition"
                  >
                    <X className="w-3 h-3" /> ยกเลิก
                  </button>
                  <button
                    onClick={() => handleSaveEdit(m.id)}
                    className="p-1 px-2.5 bg-emerald-500 text-slate-950 text-[10px] font-bold flex items-center gap-1 rounded hover:bg-emerald-400 transition"
                  >
                    <Check className="w-3 h-3" /> บันทึก
                  </button>
                </div>
              </div>
            ) : (
              <div
                key={m.id}
                onClick={() => setSelectedMemberId(m.id)}
                className="flex items-center justify-between p-3 bg-slate-800/10 hover:bg-slate-800/30 border border-slate-800/80 hover:border-slate-700 rounded-2xl cursor-pointer transition group"
                title="คลิกเพื่อดูข้อมูลสมาชิกและประวัติการโอนอย่างละเอียด"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {/* Visual Status Avatar */}
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold font-sans text-xs flex-shrink-0 transition group-hover:scale-105 ${
                      m.isPaidFully
                        ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                        : m.isPartial
                        ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                        : "bg-slate-800 text-slate-400 border border-slate-700/50"
                    }`}
                  >
                    {m.id === profileMemberId ? (profileEmoji || "🦊") : m.nickname.charAt(0).toUpperCase()}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className="text-xs font-semibold text-slate-200 truncate group-hover:text-emerald-400 transition">{m.nickname}</p>
                      {m.id === profileMemberId && (
                        <span className="text-[9px] font-sans font-semibold text-teal-400 bg-teal-500/10 border border-teal-500/25 px-1.5 py-0.5 rounded shrink-0">
                          คุณ (Me)
                        </span>
                      )}
                      {m.discordUserId ? (
                        <span
                          className="text-[9px] font-sans font-semibold text-indigo-300 bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 rounded shrink-0 flex items-center gap-1"
                          title={`ผูก Discord แล้ว: @${m.discordUsername || m.discordUserId} (${m.discordUserId})`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                          <span>@{m.discordUsername || "Discord"}</span>
                        </span>
                      ) : null}
                      {m.customLateFee === 0 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            if (!isLeader) return;
                            e.stopPropagation();
                            const choice = prompt(
                              `🛡️ ตั้งค่าค่าปรับสำหรับ ${m.nickname}:\n\n- ใส่จำนวนเงินที่ต้องการปรับ (เช่น 20, 50, 100)\n- ใส่ 0 เพื่อ "ปลอดค่าปรับ"\n- ลบข้อความให้ว่างเปล่าเพื่อ "ใช้ตามก๊วน (${lateFeePerWeek}฿)"`,
                              "0"
                            );
                            if (choice !== null) {
                              const trimmed = choice.trim();
                              if (trimmed === "") {
                                if (onUpdateMemberCustomLateFee) onUpdateMemberCustomLateFee(m.id, undefined);
                              } else {
                                const parsed = parseFloat(trimmed);
                                if (!isNaN(parsed) && parsed >= 0) {
                                  if (onUpdateMemberCustomLateFee) onUpdateMemberCustomLateFee(m.id, parsed);
                                }
                              }
                            }
                          }}
                          className={`text-[9px] font-sans font-semibold text-teal-400 bg-teal-500/10 border border-teal-500/25 px-1.5 py-0.5 rounded shrink-0 flex items-center gap-0.5 ${isLeader ? "hover:bg-teal-500/20 cursor-pointer" : ""}`}
                          title={isLeader ? "คลิกเพื่อแก้ไขค่าปรับเฉพาะคน" : "สมาชิกท่านนี้ได้รับการยกเว้นค่าปรับ"}
                        >
                          🛡️ ปลอดค่าปรับ (0฿)
                        </button>
                      ) : m.customLateFee !== undefined && m.customLateFee > 0 ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            if (!isLeader) return;
                            e.stopPropagation();
                            const choice = prompt(
                              `⚡ ตั้งค่าค่าปรับสำหรับ ${m.nickname}:\n\n- ใส่จำนวนเงินที่ต้องการปรับ (เช่น 20, 50, 100)\n- ใส่ 0 เพื่อ "ปลอดค่าปรับ"\n- ลบข้อความให้ว่างเปล่าเพื่อ "ใช้ตามก๊วน (${lateFeePerWeek}฿)"`,
                              String(m.customLateFee)
                            );
                            if (choice !== null) {
                              const trimmed = choice.trim();
                              if (trimmed === "") {
                                if (onUpdateMemberCustomLateFee) onUpdateMemberCustomLateFee(m.id, undefined);
                              } else {
                                const parsed = parseFloat(trimmed);
                                if (!isNaN(parsed) && parsed >= 0) {
                                  if (onUpdateMemberCustomLateFee) onUpdateMemberCustomLateFee(m.id, parsed);
                                }
                              }
                            }
                          }}
                          className={`text-[9px] font-sans font-bold text-rose-300 bg-rose-500/15 border border-rose-500/30 px-1.5 py-0.5 rounded shrink-0 flex items-center gap-0.5 ${isLeader ? "hover:bg-rose-500/25 cursor-pointer" : ""}`}
                          title={isLeader ? "คลิกเพื่อแก้ไขค่าปรับเฉพาะคน" : `ค่าปรับเฉพาะบุคคล ฿${m.customLateFee}/${feeUnitLabel}`}
                        >
                          ⚡ ปรับเฉพาะคน ฿{m.customLateFee}/{feeUnitLabel}
                        </button>
                      ) : null}
                      {m.name !== m.nickname && (
                        <p className="text-[10px] text-slate-500 truncate">({m.name})</p>
                      )}
                    </div>
                    <p className="text-[10px] font-mono text-slate-400">
                      {m.carryover.currentWeekStatus.carriedIn < 0 ? (
                        <>
                          โอนสัปดาห์นี้: ฿{m.carryover.currentWeekStatus.rawPaidThisWeek.toLocaleString("th-TH")} • ค้างยกมา ฿{Math.abs(m.carryover.currentWeekStatus.carriedIn).toLocaleString("th-TH")}
                        </>
                      ) : m.carryover.currentWeekStatus.carriedIn > 0 ? (
                        <>
                          สัปดาห์นี้: ฿{m.carryover.currentWeekStatus.available.toLocaleString("th-TH")} / ฿{targetAmountPerMember.toLocaleString("th-TH")} (โอน ฿{m.carryover.currentWeekStatus.rawPaidThisWeek.toLocaleString("th-TH")} + ทบ ฿{m.carryover.currentWeekStatus.carriedIn.toLocaleString("th-TH")})
                        </>
                      ) : (
                        <>
                          สัปดาห์นี้: ฿{m.carryover.currentWeekStatus.available.toLocaleString("th-TH")} / ฿{targetAmountPerMember.toLocaleString("th-TH")}
                        </>
                      )}
                    </p>
                  </div>
                </div>

                {/* Status Pill and Actions */}
                <div className="flex items-center gap-2 flex-shrink-0">
                  {m.isPaidFully ? (
                    <span className="text-[9px] font-sans font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full flex items-center gap-0.5">
                      <UserCheck className="w-3 h-3" /> ครบถ้วน
                    </span>
                  ) : m.carryover.currentWeekStatus.lateFeeThisWeek > 0 && !m.isPaidFully ? (
                    <div className="flex flex-col items-end gap-0.5">
                      <span className="text-[9px] font-sans font-bold text-rose-400 bg-rose-500/15 border border-rose-500/30 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 text-rose-400" />
                        <span>ค้างจ่าย ฿{m.carryover.currentWeekStatus.deficit.toLocaleString("th-TH")}</span>
                      </span>
                      <span className="text-[8px] text-rose-300 font-sans">
                        (รวมค่าปรับ +฿{m.carryover.currentWeekStatus.lateFeeThisWeek.toLocaleString("th-TH")})
                      </span>
                    </div>
                  ) : m.isPartial ? (
                    <span className="text-[9px] font-sans font-bold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full flex items-center gap-0.5">
                      <AlertTriangle className="w-3 h-3" /> ค้าง ฿{m.carryover.currentWeekStatus.deficit.toLocaleString("th-TH")}
                    </span>
                  ) : (
                    <span className="text-[9px] font-sans font-bold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full flex items-center gap-0.5">
                      <AlertTriangle className="w-3 h-3" /> ค้าง ฿{m.carryover.currentWeekStatus.deficit.toLocaleString("th-TH")}
                    </span>
                  )}

                  {isLeader ? (
                    <div className="flex items-center gap-1 border-l border-slate-800 pl-1.5 ml-1">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStartEdit(m);
                        }}
                        className="p-1 text-slate-500 hover:text-emerald-400 rounded-lg hover:bg-emerald-500/10 transition cursor-pointer"
                        title="แก้ไขชื่อและยอดเงินสะสม"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-600 group-hover:text-slate-400 transition ml-1" />
                  )}
                </div>
              </div>
            )
          ))}
        </div>
      )}

      {/* Memory Hint Footnote */}
      <div className="mt-4 bg-emerald-500/5 border border-emerald-500/10 rounded-2xl p-3 flex items-start gap-2 text-[10px] text-slate-400 leading-relaxed font-sans">
        <Sparkles className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-slate-300">ระบบจำชื่อผู้โอนอัตโนมัติ:</span>{" "}
          หากอัปเดตชื่อจริงให้ตรงกับข้อมูลที่สแกนจากสลิปธนาคารครั้งแรก ครั้งต่อไป AI
          จะทำการแมตช์สลิปเข้ากับรายชื่อเพื่อนคนนั้นโดยอัตโนมัติทันที
        </div>
      </div>

      {/* Member Details Modal */}
      <AnimatePresence>
        {selectedMemberId && selectedMember && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-lg p-6 shadow-2xl text-slate-100 flex flex-col max-h-[90vh]"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-12 h-12 rounded-2xl flex items-center justify-center font-bold text-lg font-sans ${
                      selectedMember.isPaidFully
                        ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                        : selectedMember.isPartial
                        ? "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                        : "bg-slate-800 text-slate-400 border border-slate-750"
                    }`}
                  >
                    {selectedMember.nickname.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-100 flex items-center gap-1.5 font-sans">
                      {selectedMember.nickname}
                      {selectedMember.isPaidFully && (
                        <Award className="w-4 h-4 text-amber-400" title="จ่ายครบก๊วนแล้ว" />
                      )}
                    </h3>
                    <p className="text-xs text-slate-400 font-sans">
                      ชื่อจริง: {selectedMember.name}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setSelectedMemberId(null)}
                    className="p-1.5 hover:bg-slate-800 rounded-xl text-slate-400 hover:text-slate-200 transition"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Scrollable Modal Content */}
              <div className="flex-1 overflow-y-auto space-y-5 pr-1 font-sans">
                {/* Visual Progress Status */}
                <div className="bg-slate-950/40 border border-slate-800/80 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400 font-sans">ความคืบหน้าการชำระเงินสัปดาห์นี้</span>
                    <span className={`font-bold font-mono ${selectedMember.isPaidFully ? "text-emerald-400" : "text-amber-400"}`}>
                      {Math.max(0, Math.min(100, Math.round((selectedMember.carryover.currentWeekStatus.available / targetAmountPerMember) * 100)))}%
                    </span>
                  </div>
                  <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        selectedMember.isPaidFully ? "bg-emerald-500" : "bg-amber-500"
                      }`}
                      style={{ width: `${Math.max(0, Math.min(100, (selectedMember.carryover.currentWeekStatus.available / targetAmountPerMember) * 100))}%` }}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-2 text-center">
                    <div className="bg-slate-900/50 p-2.5 rounded-xl border border-slate-800/50">
                      <p className="text-[10px] text-slate-400">โอนจริงสัปดาห์นี้</p>
                      <p className="text-xs font-bold font-mono text-slate-200 mt-0.5">
                        ฿{selectedMember.carryover.currentWeekStatus.rawPaidThisWeek.toLocaleString("th-TH")}
                      </p>
                    </div>
                    <div className="bg-slate-900/50 p-2.5 rounded-xl border border-slate-800/50">
                      <p className="text-[10px] text-slate-400">
                        {selectedMember.carryover.currentWeekStatus.carriedIn >= 0 ? "เงินทบสะสมมา" : "ยอดค้างสะสมมา"}
                      </p>
                      <p className={`text-xs font-bold font-mono mt-0.5 ${
                        selectedMember.carryover.currentWeekStatus.carriedIn >= 0 
                          ? "text-emerald-400" 
                          : selectedMember.carryover.currentWeekStatus.rawPaidThisWeek >= Math.abs(selectedMember.carryover.currentWeekStatus.carriedIn)
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}>
                        {selectedMember.carryover.currentWeekStatus.carriedIn >= 0 ? (
                          `+฿${Math.abs(selectedMember.carryover.currentWeekStatus.carriedIn).toLocaleString("th-TH")}`
                        ) : selectedMember.carryover.currentWeekStatus.rawPaidThisWeek >= Math.abs(selectedMember.carryover.currentWeekStatus.carriedIn) ? (
                          <span>
                            <span className="line-through text-slate-500 font-normal mr-1.5">-฿{Math.abs(selectedMember.carryover.currentWeekStatus.carriedIn).toLocaleString("th-TH")}</span>
                            <span className="text-emerald-400">฿0</span>
                            <span className="block text-[9px] font-sans font-normal text-emerald-400 mt-0.5">✓ จ่ายทบยอดค้างครบแล้ว</span>
                          </span>
                        ) : (
                          `-฿${Math.abs(selectedMember.carryover.currentWeekStatus.carriedIn).toLocaleString("th-TH")}`
                        )}
                      </p>
                    </div>
                    <div className="bg-slate-900/50 p-2.5 rounded-xl border border-slate-800/50">
                      <p className="text-[10px] text-slate-400">ยอดสุทธิสัปดาห์นี้</p>
                      <p className={`text-xs font-bold font-mono mt-0.5 ${selectedMember.carryover.currentWeekStatus.available >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                        ฿{selectedMember.carryover.currentWeekStatus.available.toLocaleString("th-TH")}
                      </p>
                      {selectedMember.carryover.currentWeekStatus.lateFeeThisWeek > 0 && (
                        <p className="text-[9px] text-rose-300/80 font-sans mt-0.5">
                          (หักค่าปรับรอบนี้ -฿{selectedMember.carryover.currentWeekStatus.lateFeeThisWeek.toLocaleString("th-TH")})
                        </p>
                      )}
                    </div>
                  </div>

                  {selectedMember.carryover.currentWeekStatus.totalLateFeeInDeficit > 0 && !selectedMember.isPaidFully && (
                    <div className="bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs py-2 px-3 rounded-xl flex items-center gap-1.5 justify-center font-semibold flex-wrap text-center">
                      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                      <span>
                        ⚡ ค่าปรับรวมในยอดค้าง: <strong className="text-rose-400 font-mono">+฿{selectedMember.carryover.currentWeekStatus.totalLateFeeInDeficit.toLocaleString("th-TH")}</strong>
                        {selectedMember.carryover.currentWeekStatus.lateFeeThisWeek > 0 && selectedMember.carryover.currentWeekStatus.totalLateFeeInDeficit > selectedMember.carryover.currentWeekStatus.lateFeeThisWeek && (
                          <span className="text-[10px] font-normal text-rose-300/80 ml-1">
                            (รอบนี้ +฿{selectedMember.carryover.currentWeekStatus.lateFeeThisWeek.toLocaleString("th-TH")})
                          </span>
                        )}
                      </span>
                    </div>
                  )}

                  {selectedMember.isPaidFully ? (
                    <div className="flex flex-col gap-1.5">
                      <div className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs py-2 px-3 rounded-xl flex items-center gap-1.5 justify-center font-semibold">
                        <Sparkles className="w-4 h-4 animate-spin-slow" /> จ่ายครบถ้วนสัปดาห์นี้แล้ว ขอบคุณน้า! 🎉
                      </div>
                      {selectedMember.carryover.currentWeekStatus.carriedOut > 0 && (
                        <div className="bg-blue-500/10 border border-blue-500/20 text-blue-300 text-[11px] py-1.5 px-3 rounded-xl flex items-center gap-1.5 justify-center">
                          <Coins className="w-4 h-4 text-amber-400" />
                          <span>มียอดเงินโอนเกินสะสมทบไปสัปดาห์หน้า: <strong className="text-emerald-400">฿{selectedMember.carryover.currentWeekStatus.carriedOut.toLocaleString("th-TH")}</strong></span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs py-2 px-3 rounded-xl flex items-center gap-1.5 justify-center font-medium">
                      <AlertTriangle className="w-4 h-4" /> ยังค้างสุทธิอีก ฿{(selectedMember.carryover.currentWeekStatus.deficit).toLocaleString("th-TH")} (เป้าสัปดาห์ละ ฿{targetAmountPerMember.toLocaleString("th-TH")})
                    </div>
                  )}
                </div>

                {/* Rollover / Carryover History Timeline */}
                <div className="bg-slate-950/20 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <h4 className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                    <History className="w-4 h-4 text-emerald-400" />
                    ประวัติการทบยอดเงินรายสัปดาห์ ({selectedMember.carryover.weeksHistory.length})
                  </h4>

                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {selectedMember.carryover.weeksHistory.map((week, idx) => {
                      const isLast = idx === selectedMember.carryover.weeksHistory.length - 1;
                      return (
                        <div key={idx} className="bg-slate-900/60 border border-slate-850 p-3 rounded-xl text-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-200 flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              สัปดาห์ที่ {idx + 1}: {week.label}
                              {isLast && (
                                <span className="text-[9px] font-bold text-blue-400 bg-blue-500/10 border border-blue-500/20 px-1 py-0.2 rounded">สัปดาห์ปัจจุบัน</span>
                              )}
                            </span>
                            {week.isPaidFully ? (
                              <span className="text-[9px] font-sans font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-full">
                                ครบถ้วน
                              </span>
                            ) : (
                              <span className="text-[9px] font-sans font-bold text-amber-400 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full">
                                ค้าง ฿{week.deficit.toLocaleString("th-TH")}
                              </span>
                            )}
                          </div>

                          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-slate-400 border-t border-slate-800/40 pt-1.5 font-sans">
                            <div className="flex items-center justify-between">
                              <span>ยอดโอนจริงสัปดาห์นี้:</span>
                              <span className="font-mono text-slate-200">฿{week.rawPaid}</span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span>{week.carriedIn >= 0 ? "ยกมาจากสัปดาห์ก่อน:" : "ยอดค้างจากสัปดาห์ก่อน:"}</span>
                              <span className={`font-mono ${week.carriedIn >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                                {week.carriedIn >= 0 ? `+฿${week.carriedIn.toLocaleString("th-TH")}` : `-฿${Math.abs(week.carriedIn).toLocaleString("th-TH")}`}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span>เป้าหมายประจำสัปดาห์:</span>
                              <span className="font-mono text-slate-300">฿{week.target}</span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span>รวมยอดที่มีในระบบ:</span>
                              <span className={`font-mono ${week.available >= 0 ? "text-slate-200" : "text-rose-400"}`}>
                                ฿{week.available.toLocaleString("th-TH")}
                              </span>
                            </div>
                          </div>

                          {week.lateFee > 0 && (
                            <div className="bg-rose-500/10 border border-rose-500/25 text-rose-300 text-[10px] py-1 px-2 rounded-lg flex items-center justify-between gap-2 flex-wrap">
                              <span className="flex items-center gap-1 font-semibold">
                                <AlertTriangle className="w-3 h-3 text-rose-400 shrink-0" />
                                <span>
                                  ค่าปรับจ่ายล่าช้าในสัปดาห์นี้{week.lateFeeDetail ? ` (${week.lateFeeDetail})` : ""}:
                                </span>
                              </span>
                              <strong className="font-mono text-rose-400">+฿{week.lateFee.toLocaleString("th-TH")}</strong>
                            </div>
                          )}

                          {week.carriedOut > 0 && (
                            <div className="bg-emerald-500/5 border border-emerald-500/10 text-emerald-400 text-[10px] py-1 px-2 rounded-lg flex items-center justify-between">
                              <span className="flex items-center gap-1">
                                <ArrowRightLeft className="w-3 h-3 text-emerald-400" />
                                <span>ยอดเงินส่วนเกินโอนสะสมทบไป:</span>
                              </span>
                              <strong className="font-mono">฿{week.carriedOut}</strong>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Custom Late Fee Management for this Member */}
                <div className="bg-slate-950/40 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-slate-200 flex items-center gap-1.5 font-sans">
                      <AlertTriangle className="w-4 h-4 text-amber-400" />
                      <span>การตั้งค่าค่าปรับเฉพาะบุคคล (Custom Late Fee)</span>
                    </h4>
                    {selectedMember.customLateFee === 0 ? (
                      <span className="text-[10px] font-sans font-bold text-teal-400 bg-teal-500/10 border border-teal-500/30 px-2 py-0.5 rounded-full">
                        🛡️ ปลอดค่าปรับ (฿0)
                      </span>
                    ) : selectedMember.customLateFee !== undefined && selectedMember.customLateFee > 0 ? (
                      <span className="text-[10px] font-sans font-bold text-rose-300 bg-rose-500/10 border border-rose-500/30 px-2 py-0.5 rounded-full">
                        ⚡ ปรับ ฿{selectedMember.customLateFee}/{feeUnitLabel}
                      </span>
                    ) : (
                      <span className="text-[10px] font-sans font-medium text-slate-400 bg-slate-800/80 border border-slate-700 px-2 py-0.5 rounded-full">
                        ใช้ตามก๊วน (฿{lateFeePerWeek}/{feeUnitLabel})
                      </span>
                    )}
                  </div>

                  <p className="text-slate-400 text-[11px] leading-relaxed font-sans">
                    {selectedMember.customLateFee === 0
                      ? `สมาชิกท่านนี้ได้รับการยกเว้นค่าปรับ (เมื่อมียอดค้างชำระจะไม่ถูกบวกค่าปรับ)`
                      : selectedMember.customLateFee !== undefined && selectedMember.customLateFee > 0
                      ? `สมาชิกท่านนี้ถูกตั้งค่าปรับเริ่มต้นพิเศษไว้ที่ ฿${selectedMember.customLateFee} ต่อ${feeUnitLabel} (แทนค่าปรับเริ่มต้นของก๊วน ฿${lateFeePerWeek})`
                      : `ปัจจุบันสมาชิกท่านนี้คิดค่าปรับตามกฎของก๊วน: ${formatLateFeeRuleText(lateFeePerWeek, lateFeeOptions)}`}
                  </p>

                  {isLeader && (
                    <div className="pt-2 border-t border-slate-800/60 space-y-2">
                      <p className="text-[10px] font-semibold text-slate-300 font-sans">
                        ⚙️ สิทธิ์หัวหน้า: ปรับเปลี่ยนค่าปรับสำหรับ {selectedMember.nickname} ได้ทันที:
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (onUpdateMemberCustomLateFee) {
                              onUpdateMemberCustomLateFee(selectedMember.id, undefined);
                            } else if (onEditMember) {
                              onEditMember(
                                selectedMember.id,
                                selectedMember.name,
                                selectedMember.nickname,
                                selectedMember.totalPaid,
                                selectedMember.initialCarryover,
                                undefined
                              );
                            }
                          }}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer flex items-center gap-1 ${
                            selectedMember.customLateFee === undefined
                              ? "bg-slate-700 text-slate-100 border border-slate-600 shadow-sm"
                              : "bg-slate-900 text-slate-400 hover:text-slate-200 border border-slate-800 hover:border-slate-700"
                          }`}
                        >
                          <span>ตามก๊วน ({lateFeePerWeek}฿)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            if (onUpdateMemberCustomLateFee) {
                              onUpdateMemberCustomLateFee(selectedMember.id, 0);
                            } else if (onEditMember) {
                              onEditMember(
                                selectedMember.id,
                                selectedMember.name,
                                selectedMember.nickname,
                                selectedMember.totalPaid,
                                selectedMember.initialCarryover,
                                0
                              );
                            }
                          }}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer flex items-center gap-1 ${
                            selectedMember.customLateFee === 0
                              ? "bg-teal-500 text-slate-950 font-bold shadow-md shadow-teal-950/40"
                              : "bg-teal-500/10 text-teal-400 hover:bg-teal-500/20 border border-teal-500/30"
                          }`}
                        >
                          <span>🛡️ ปลอดค่าปรับ (0฿)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const inputVal = prompt(
                              `ระบุค่าปรับเฉพาะบุคคลสำหรับ ${selectedMember.nickname} (บาท/สัปดาห์):\n\n- ใส่ตัวเลข เช่น 20, 50, 100\n- ใส่ 0 สำหรับปลอดค่าปรับ\n- ปล่อยว่างเพื่อใช้ตามก๊วน (${lateFeePerWeek}฿)`,
                              selectedMember.customLateFee !== undefined ? String(selectedMember.customLateFee) : String(lateFeePerWeek)
                            );
                            if (inputVal !== null) {
                              const trimmed = inputVal.trim();
                              if (trimmed === "") {
                                if (onUpdateMemberCustomLateFee) {
                                  onUpdateMemberCustomLateFee(selectedMember.id, undefined);
                                } else if (onEditMember) {
                                  onEditMember(
                                    selectedMember.id,
                                    selectedMember.name,
                                    selectedMember.nickname,
                                    selectedMember.totalPaid,
                                    selectedMember.initialCarryover,
                                    undefined
                                  );
                                }
                              } else {
                                const parsed = parseFloat(trimmed);
                                if (!isNaN(parsed) && parsed >= 0) {
                                  if (onUpdateMemberCustomLateFee) {
                                    onUpdateMemberCustomLateFee(selectedMember.id, parsed);
                                  } else if (onEditMember) {
                                    onEditMember(
                                      selectedMember.id,
                                      selectedMember.name,
                                      selectedMember.nickname,
                                      selectedMember.totalPaid,
                                      selectedMember.initialCarryover,
                                      parsed
                                    );
                                  }
                                }
                              }
                            }
                          }}
                          className="px-3 py-1.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 hover:text-amber-300 border border-amber-500/30 rounded-xl text-xs font-semibold transition cursor-pointer flex items-center gap-1"
                        >
                          <Edit2 className="w-3 h-3" />
                          <span>กำหนดจำนวนเงินเอง...</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Slip AI Auto Match Details */}
                <div className="bg-slate-950/20 border border-slate-850 p-3.5 rounded-2xl space-y-2 text-xs">
                  <h4 className="font-bold text-slate-200 flex items-center gap-1.5 font-sans">
                    <Info className="w-4 h-4 text-emerald-400" /> ข้อมูลสำหรับการสแกนสลิปด้วย AI
                  </h4>
                  <p className="text-slate-400 text-[11px] leading-relaxed font-sans">
                    เมื่ออัปโหลดสลิปที่โอนโดยคุณ <strong className="text-slate-200">"{selectedMember.name}"</strong> ระบบ AI สลิปบัดดี้จะทำการสแกนชื่อผู้โอนในสลิปและจับคู่เข้ากับบัญชีนี้โดยอัตโนมัติทันที
                  </p>
                  {isLeader && (
                    <div className="pt-1">
                      <button
                        onClick={() => {
                          handleStartEdit(selectedMember);
                          setSelectedMemberId(null);
                        }}
                        className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 focus:outline-none"
                      >
                        <Edit2 className="w-3 h-3" /> แก้ไขชื่อหรือยอดโอนสะสมโดยหัวหน้ากลุ่ม
                      </button>
                    </div>
                  )}
                </div>

                {/* Member Transactions */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4 text-emerald-400" />
                    ประวัติการทำรายการ ({selectedMemberTxs.length})
                  </h4>

                  {selectedMemberTxs.length === 0 ? (
                    <div className="text-center py-8 bg-slate-950/30 border border-dashed border-slate-800 rounded-2xl text-slate-500 text-xs font-sans">
                      ยังไม่มีรายการโอนเงินในกลุ่มนี้
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {selectedMemberTxs.map((tx) => (
                        <div
                          key={tx.id}
                          onClick={() => setSelectedSlipTx(tx)}
                          className="flex items-center justify-between p-3 bg-slate-950/40 border border-slate-800/60 rounded-xl text-xs hover:border-emerald-500/40 hover:bg-slate-900/60 transition cursor-pointer group"
                          title={isLeader ? "คลิกเพื่อดูรูปสลิปที่แนบมา" : "คลิกเพื่อดูรายละเอียดรายการโอน"}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="p-2 bg-slate-900 border border-slate-800 rounded-lg text-emerald-400 flex-shrink-0">
                              <Landmark className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-200 truncate">
                                โอนผ่าน {tx.bank || "ธนาคาร"}
                              </p>
                              <div className="flex items-center gap-2 text-[10px] text-slate-500 font-mono mt-0.5">
                                <span className="flex items-center gap-0.5">
                                  <Calendar className="w-2.5 h-2.5" /> {tx.date}
                                </span>
                                <span className="flex items-center gap-0.5">
                                  <Clock className="w-2.5 h-2.5" /> {tx.time}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 flex-shrink-0 pl-2">
                            {tx.slipImageUrl && (
                              isLeader ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedSlipTx(tx);
                                  }}
                                  className="px-2 py-1 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-lg text-[10px] font-sans font-medium flex items-center gap-1 transition cursor-pointer shadow-sm active:scale-95"
                                  title="ดูรูปสลิปโอนเงิน (เฉพาะหัวหน้าก๊วน)"
                                >
                                  <FileImage className="w-3 h-3 text-emerald-400" />
                                  <span>ดูสลิป</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedSlipTx(tx);
                                  }}
                                  className="px-2 py-1 bg-slate-850 hover:bg-slate-800 text-slate-400 border border-slate-700/60 rounded-lg text-[10px] font-sans flex items-center gap-1 transition cursor-pointer"
                                  title="มีรูปภาพสลิป (เฉพาะหัวหน้ากลุ่มเท่านั้นที่ดูได้)"
                                >
                                  <Lock className="w-2.5 h-2.5 text-amber-400/80" />
                                  <span>สลิป 🔒</span>
                                </button>
                              )
                            )}

                            <div className="text-right">
                              <p className={`font-bold font-mono text-xs ${tx.amount < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                                {tx.amount < 0 ? "-" : "+"}฿{Math.abs(tx.amount).toLocaleString("th-TH")}
                              </p>
                              {tx.isAiParsed ? (
                                <span className="text-[8px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/15 px-1 py-0.2 rounded font-sans">
                                  AI สแกนผ่าน
                                </span>
                              ) : (
                                <span className="text-[8px] font-semibold text-slate-500 bg-slate-850 border border-slate-800 px-1 py-0.2 rounded font-sans">
                                  คีย์มือ
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="border-t border-slate-800 pt-4 mt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedMemberId(null)}
                  className="px-5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold rounded-xl text-xs transition cursor-pointer"
                >
                  ปิดหน้าต่าง
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Slip Image Viewer Modal */}
      <SlipImageViewerModal
        transaction={selectedSlipTx}
        members={members}
        isLeader={isLeader}
        onClose={() => setSelectedSlipTx(null)}
      />
    </div>
  );
}
