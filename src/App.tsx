import React, { useState, useEffect, useMemo } from "react";
import { Group, LateFeeMode, LateFeeUnit, Member, Transaction, ParsedSlipResult } from "./types";
import Header from "./components/Header";
import WeeklyChart from "./components/WeeklyChart";
import SlipUploader from "./components/SlipUploader";
import MemberManager from "./components/MemberManager";
import TransactionHistory from "./components/TransactionHistory";
import { AppTheme } from "./components/ThemeSelectorModal";
import { HelpCircle, Landmark, Sparkles, ShieldAlert, ShieldCheck, Trash2, Key, Share2, Copy, Check, Settings, Crown, Users, Pencil, AlertTriangle, RotateCcw, Radio, Send, Bell, BellRing, Bot, Terminal, ExternalLink, MessageSquareCode, Eye, Play, Clock, Zap, X, Receipt, BarChart3, ArrowRight, ChevronRight, Layers } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { collection, doc, getDoc, setDoc, deleteDoc, updateDoc, onSnapshot, writeBatch, deleteField, addDoc } from "firebase/firestore";
import { db } from "./lib/firebase";
import { restoreStarterGroupData } from "./lib/restoreStarterData";
import {
  ALL_WEEKDAYS,
  THAI_WEEKDAY_LABELS,
  buildUpdatedRuleHistory,
  calculateMemberCarryover,
  formatLateFeeRuleText,
  getBangkokDateString,
  getBangkokTimeString,
  getGroupLateFeeOptions,
  getMondayOfDate,
  normalizeDateString,
  normalizeLateFeeDays,
  parseTxDateTime,
  roundBaht,
  toAmount,
} from "./lib/carryover";
import {
  safeFetchJson,
  testDiscordWebhookDirect,
  testDiscordOverdueWebhookDirect,
  sendDiscordOverdueWebhookDirect,
  createClientOverdueEmbed,
} from "./lib/safeApi";
import { schedulerHeartbeat } from "./lib/schedulerHeartbeat";

const ALL_HOURLY_SLOTS = Array.from({ length: 24 }, (_, i) => {
  const h = String(i).padStart(2, "0");
  return `${h}:00`;
});

const DEFAULT_SCHEDULED_SLOTS = ["06:00", "09:00", "12:00", "15:00", "18:00", "20:00"];

function isFirestoreQuotaError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || err || "").toLowerCase();
  return code.includes("resource-exhausted") || msg.includes("quota") || msg.includes("resource_exhausted");
}

function loadCachedArray<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem("sb_device_id");
    if (existing && existing.trim()) return existing.trim();
    const generated = `DEV-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
    localStorage.setItem("sb_device_id", generated);
    return generated;
  } catch {
    return `DEV-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
  }
}

export default function App() {
  const [groups, setGroups] = useState<Group[]>(() => loadCachedArray<Group>("sb_cache_groups"));
  const [members, setMembers] = useState<Member[]>(() => loadCachedArray<Member>("sb_cache_members"));
  const [transactions, setTransactions] = useState<Transaction[]>(() => loadCachedArray<Transaction>("sb_cache_txs"));
  const [firestoreQuotaExceeded, setFirestoreQuotaExceeded] = useState(false);
  const [quotaBannerDismissed, setQuotaBannerDismissed] = useState(false);
  const [deviceId, setDeviceId] = useState<string>(() => getOrCreateDeviceId());
  const [profileNickname, setProfileNickname] = useState<string>(() => localStorage.getItem("sb_profile_nickname") || "");
  const [profileRealName, setProfileRealName] = useState<string>(() => localStorage.getItem("sb_profile_realname") || "");
  const [profileEmoji, setProfileEmoji] = useState<string>(() => localStorage.getItem("sb_profile_emoji") || "🦊");
  const [profileMemberId, setProfileMemberId] = useState<string>(() => localStorage.getItem("sb_profile_member_id") || "");
  const [onboardLoading, setOnboardLoading] = useState(false);
  const [selectedOnboardGroup, setSelectedOnboardGroup] = useState<Group | null>(null);
  const [editCurrentBalanceNonce, setEditCurrentBalanceNonce] = useState(0);

  // Color Theme State: "mint" | "light" | "ocean" | "latte" | "indigo"
  const [currentTheme, setCurrentTheme] = useState<AppTheme>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("slipbuddy_theme");
      if (saved && ["mint", "light", "ocean", "latte", "indigo"].includes(saved)) {
        return saved as AppTheme;
      }
    }
    return "mint";
  });

  const handleChangeTheme = (theme: AppTheme) => {
    setCurrentTheme(theme);
    if (typeof window !== "undefined") {
      localStorage.setItem("slipbuddy_theme", theme);
      document.documentElement.setAttribute("data-theme", theme);
    }
  };

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", currentTheme);
  }, [currentTheme]);

  const [activeGroupId, setActiveGroupId] = useState<string>(() => localStorage.getItem("sb_active_id") || "");

  // Page navigation state: "uploader" | "transactions" | "members" | "overview"
  const [activePage, setActivePage] = useState<"uploader" | "transactions" | "members" | "overview">(() => {
    if (typeof window !== "undefined") {
      const hash = window.location.hash.replace("#", "");
      if (["uploader", "transactions", "members", "overview"].includes(hash)) {
        return hash as any;
      }
      const saved = localStorage.getItem("sb_active_page");
      if (["uploader", "transactions", "members", "overview"].includes(saved || "")) {
        return saved as any;
      }
    }
    return "uploader";
  });

  const handleSelectPage = (page: "uploader" | "transactions" | "members" | "overview") => {
    setActivePage(page);
    if (typeof window !== "undefined") {
      localStorage.setItem("sb_active_page", page);
      try {
        window.location.hash = page;
      } catch {}
    }
  };

  useEffect(() => {
    const handleHash = () => {
      const hash = window.location.hash.replace("#", "");
      if (["uploader", "transactions", "members", "overview"].includes(hash)) {
        setActivePage(hash as any);
      }
    };
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, []);
  const [createdGroupIds, setCreatedGroupIds] = useState<string[]>(() => loadCachedArray<string>("sb_created_groups"));

  const [onboardCode, setOnboardCode] = useState("");
  const [onboardError, setOnboardError] = useState("");
  const [onboardSuccess, setOnboardSuccess] = useState("");

  const [showMainDeleteConfirm, setShowMainDeleteConfirm] = useState(false);
  const [showMainDeleteSuccess, setShowMainDeleteSuccess] = useState(false);
  const [showResetDataModal, setShowResetDataModal] = useState(false);
  const [resetDataLoading, setResetDataLoading] = useState(false);
  const [copiedGroupPasscode, setCopiedGroupPasscode] = useState(false);

  // Group edit states for Leader
  const [showEditGroupModal, setShowEditGroupModal] = useState(false);
  const [editGroupName, setEditGroupName] = useState("");
  const [editTargetAmount, setEditTargetAmount] = useState<number>(200);
  const [editGroupDesc, setEditGroupDesc] = useState("");
  const [editGroupPasscode, setEditGroupPasscode] = useState("");
  const [editGroupError, setEditGroupError] = useState("");
  const [editGroupSuccess, setEditGroupSuccess] = useState(false);
  const [editLateFeePerWeek, setEditLateFeePerWeek] = useState<number>(0);
  const [editLateFeeMode, setEditLateFeeMode] = useState<LateFeeMode>("flat");
  const [editLateFeeIncrement, setEditLateFeeIncrement] = useState<number>(0);
  const [editLateFeeUnit, setEditLateFeeUnit] = useState<LateFeeUnit>("week");
  const [editLateFeeIncrementUnit, setEditLateFeeIncrementUnit] = useState<LateFeeUnit>("week");
  const [editLateFeeDays, setEditLateFeeDays] = useState<number[]>([1]);
  const [editLateFeeNote, setEditLateFeeNote] = useState("");
  const [editLeaderPasscode, setEditLeaderPasscode] = useState("");
  const [editCoLeadersInput, setEditCoLeadersInput] = useState("");
  const [claimLeaderPasscodeInput, setClaimLeaderPasscodeInput] = useState("");
  const [claimLeaderError, setClaimLeaderError] = useState("");
  const [claimLeaderSuccess, setClaimLeaderSuccess] = useState(false);

  // Discord Webhook 1 (สลิป/การโอนเงิน) & Bot states
  const [editDiscordWebhookUrl, setEditDiscordWebhookUrl] = useState("");
  const [editDiscordWebhookEnabled, setEditDiscordWebhookEnabled] = useState(false);
  const [editDiscordNotifyOnSlip, setEditDiscordNotifyOnSlip] = useState(true);
  const [editDiscordNotifyOnManualTx, setEditDiscordNotifyOnManualTx] = useState(true);
  const [editDiscordSendSlipImage, setEditDiscordSendSlipImage] = useState(true);

  // Discord Webhook 2 (แจ้งเตือนรายชื่อยอดค้าง)
  const [editDiscordOverdueWebhookUrl, setEditDiscordOverdueWebhookUrl] = useState("");
  const [editDiscordOverdueWebhookEnabled, setEditDiscordOverdueWebhookEnabled] = useState(false);
  const [editDiscordOverdueNotifyOnTransfer, setEditDiscordOverdueNotifyOnTransfer] = useState(true);
  const [editDiscordOverdueAutoSchedule, setEditDiscordOverdueAutoSchedule] = useState(true);
  const [editDiscordOverdueScheduleSlots, setEditDiscordOverdueScheduleSlots] = useState<string[]>(DEFAULT_SCHEDULED_SLOTS);
  const [editDiscordOverdueMentionText, setEditDiscordOverdueMentionText] = useState("");
  const [discordOverdueTesting, setDiscordOverdueTesting] = useState(false);
  const [discordOverdueTestResult, setDiscordOverdueTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [discordOverdueBroadcasting, setDiscordOverdueBroadcasting] = useState(false);
  const [discordOverdueBroadcastResult, setDiscordOverdueBroadcastResult] = useState<{ success: boolean; message: string } | null>(null);

  const [editDiscordBotToken, setEditDiscordBotToken] = useState("");
  const [editDiscordBotEnabled, setEditDiscordBotEnabled] = useState(false);
  const [editDiscordChannelId, setEditDiscordChannelId] = useState("");
  const [discordBotConnecting, setDiscordBotConnecting] = useState(false);
  const [discordBotStatus, setDiscordBotStatus] = useState<{ isConnected: boolean; botUsername?: string } | null>(null);
  const [discordTesting, setDiscordTesting] = useState(false);
  const [discordTestResult, setDiscordTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [commandPreviewCmd, setCommandPreviewCmd] = useState<string | null>(null);
  const [commandPreviewData, setCommandPreviewData] = useState<any | null>(null);
  const [commandPreviewLoading, setCommandPreviewLoading] = useState(false);
  const [commandSendSuccess, setCommandSendSuccess] = useState<string | null>(null);

  // Automated scheduler status and triggers
  const [cronChecking, setCronChecking] = useState(false);
  const [cronCheckResult, setCronCheckResult] = useState<string | null>(null);
  const [cronCopied, setCronCopied] = useState(false);
  const [showCronGuideModal, setShowCronGuideModal] = useState(false);
  const [serverCronPingUrl, setServerCronPingUrl] = useState<string>("");

  useEffect(() => {
    schedulerHeartbeat.start();
    // Fetch server public cron URL
    fetch("/api/discord/scheduler/status")
      .then((r) => r.json())
      .then((d) => {
        if (d?.cronPingUrl) {
          setServerCronPingUrl(d.cronPingUrl);
        }
      })
      .catch(() => {});

    return () => {
      schedulerHeartbeat.stop();
    };
  }, []);

  const handleTriggerSchedulerCheckNow = async () => {
    setCronChecking(true);
    setCronCheckResult(null);
    try {
      const res = await safeFetchJson<{ success: boolean; sent?: number; error?: string }>(
        "/api/discord/scheduler/trigger-now",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bypassDedup: true }),
        }
      );
      if (res?.ok && res?.data?.success) {
        setCronCheckResult(`✓ ส่งการ์ดยอดค้างเข้า Discord สำเร็จแล้ว! (ส่ง ${res.data.sent || 1} รายการ)`);
      } else {
        setCronCheckResult(`แจ้งเตือน: ${res?.error || res?.data?.error || "ไม่สามารถส่งได้"}`);
      }
    } catch (err: any) {
      setCronCheckResult(`ผิดพลาด: ${err.message}`);
    } finally {
      setCronChecking(false);
      setTimeout(() => setCronCheckResult(null), 7000);
    }
  };

  const handleResetTodaySlots = async () => {
    setCronChecking(true);
    setCronCheckResult(null);
    try {
      const res = await safeFetchJson<{ success: boolean; count?: number; error?: string }>(
        "/api/discord/scheduler/reset-today",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ groupId: activeGroupId }),
        }
      );
      if (res?.ok && res?.data?.success) {
        setCronCheckResult("✓ รีเซ็ตคิวส่งของวันนี้เรียบร้อยแล้ว สามารถเริ่มส่งรอบเวลาวันนี้ได้ใหม่ทันที");
      } else {
        setCronCheckResult(`ผิดพลาด: ${res?.error || res?.data?.error || "ไม่สามารถรีเซ็ตได้"}`);
      }
    } catch (err: any) {
      setCronCheckResult(`ผิดพลาด: ${err.message}`);
    } finally {
      setCronChecking(false);
      setTimeout(() => setCronCheckResult(null), 6000);
    }
  };

  const handleCopyCronUrl = () => {
    const url = serverCronPingUrl || schedulerHeartbeat.getCronPingUrl();
    navigator.clipboard.writeText(url);
    setCronCopied(true);
    setTimeout(() => setCronCopied(false), 2500);
  };

  const [unlockedGroupIds, setUnlockedGroupIds] = useState<string[]>(() => loadCachedArray<string>("sb_unlocked_groups"));

  // Compute leader status dynamically (Creator has leader status)
  const isLeader = createdGroupIds.includes(activeGroupId);

  // Filter groups that the current device is authorized to see
  const visibleGroups = groups.filter((g) => {
    if (createdGroupIds.includes(g.id)) return true; // Creator can always see
    if (!g.passcode) return true; // Public group with no passcode
    return unlockedGroupIds.includes(g.id);
  });

  // Load state from Firestore in real-time
  useEffect(() => {
    const handleListenerError = (label: string, error: any) => {
      if (isFirestoreQuotaError(error)) {
        setFirestoreQuotaExceeded(true);
        console.warn(`[Firestore] ${label} paused: daily read quota exceeded.`);
      } else {
        console.error(`Firestore ${label} listener error:`, error);
      }
    };

    const unsubscribeGroups = onSnapshot(
      collection(db, "groups"),
      (snapshot) => {
        setFirestoreQuotaExceeded(false);
        const fetchedGroups: Group[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Group;
          fetchedGroups.push({ ...data, id: data.id || docSnap.id });
        });
        fetchedGroups.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
        setGroups(fetchedGroups);
        try {
          localStorage.setItem("sb_cache_groups", JSON.stringify(fetchedGroups));
        } catch {}
      },
      (error) => handleListenerError("groups", error)
    );

    const unsubscribeMembers = onSnapshot(
      collection(db, "members"),
      (snapshot) => {
        setFirestoreQuotaExceeded(false);
        const fetchedMembers: Member[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Member;
          fetchedMembers.push({ ...data, id: data.id || docSnap.id });
        });
        setMembers(fetchedMembers);
        try {
          localStorage.setItem("sb_cache_members", JSON.stringify(fetchedMembers));
        } catch {}
      },
      (error) => handleListenerError("members", error)
    );

    const unsubscribeTransactions = onSnapshot(
      collection(db, "transactions"),
      (snapshot) => {
        setFirestoreQuotaExceeded(false);
        const fetchedTransactions: Transaction[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as Transaction;
          fetchedTransactions.push({ ...data, id: data.id || docSnap.id });
        });
        fetchedTransactions.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        setTransactions(fetchedTransactions);
        try {
          // Strip large base64 slip images in localStorage cache to avoid storage quota issues
          const slimTxs = fetchedTransactions.map(({ slipImageUrl, ...rest }) => rest);
          localStorage.setItem("sb_cache_txs", JSON.stringify(slimTxs));
        } catch {}
      },
      (error) => handleListenerError("transactions", error)
    );

    return () => {
      unsubscribeGroups();
      unsubscribeMembers();
      unsubscribeTransactions();
    };
  }, []);

  // Load device record from Firestore once on deviceId change
  useEffect(() => {
    if (!deviceId) return;
    let cancelled = false;
    getDoc(doc(db, "devices", deviceId))
      .then((snap) => {
        if (cancelled || !snap.exists()) return;
        const data = snap.data();
        if (Array.isArray(data.createdGroupIds) && data.createdGroupIds.length > 0) {
          setCreatedGroupIds((prev) => {
            const merged = Array.from(new Set([...prev, ...data.createdGroupIds]));
            localStorage.setItem("sb_created_groups", JSON.stringify(merged));
            return merged;
          });
        }
        if (Array.isArray(data.unlockedGroupIds) && data.unlockedGroupIds.length > 0) {
          setUnlockedGroupIds((prev) => {
            const merged = Array.from(new Set([...prev, ...data.unlockedGroupIds]));
            localStorage.setItem("sb_unlocked_groups", JSON.stringify(merged));
            return merged;
          });
        }
        if (data.lastActiveGroupId && !localStorage.getItem("sb_active_id")) {
          setActiveGroupId(String(data.lastActiveGroupId));
          localStorage.setItem("sb_active_id", String(data.lastActiveGroupId));
        }
        if (data.profileNickname && !localStorage.getItem("sb_profile_nickname")) {
          setProfileNickname(String(data.profileNickname));
          localStorage.setItem("sb_profile_nickname", String(data.profileNickname));
        }
        if (data.profileRealName && !localStorage.getItem("sb_profile_realname")) {
          setProfileRealName(String(data.profileRealName));
          localStorage.setItem("sb_profile_realname", String(data.profileRealName));
        }
        if (data.profileEmoji && !localStorage.getItem("sb_profile_emoji")) {
          setProfileEmoji(String(data.profileEmoji));
          localStorage.setItem("sb_profile_emoji", String(data.profileEmoji));
        }
        if (data.profileMemberId && !localStorage.getItem("sb_profile_member_id")) {
          setProfileMemberId(String(data.profileMemberId));
          localStorage.setItem("sb_profile_member_id", String(data.profileMemberId));
        }
      })
      .catch((err) => {
        if (!isFirestoreQuotaError(err)) {
          console.warn("Error loading device record from Firestore:", err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId]);

  // Persist device state to Firestore (debounced)
  useEffect(() => {
    if (!deviceId || firestoreQuotaExceeded) return;
    const timer = setTimeout(() => {
      setDoc(
        doc(db, "devices", deviceId),
        {
          id: deviceId,
          createdGroupIds,
          unlockedGroupIds,
          lastActiveGroupId: activeGroupId,
          profileNickname,
          profileRealName,
          profileEmoji,
          profileMemberId,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      ).catch((err) => {
        if (!isFirestoreQuotaError(err)) {
          console.warn("Error syncing device record:", err);
        }
      });
    }, 600);
    return () => clearTimeout(timer);
  }, [
    deviceId,
    firestoreQuotaExceeded,
    createdGroupIds,
    unlockedGroupIds,
    activeGroupId,
    profileNickname,
    profileRealName,
    profileEmoji,
    profileMemberId,
  ]);

  // Ensure activeGroupId is always set to a visible group
  useEffect(() => {
    if (visibleGroups.length > 0) {
      const isCurrentActiveVisible = visibleGroups.some((g) => g.id === activeGroupId);
      if (!isCurrentActiveVisible) {
        const nextActiveId = visibleGroups[0].id;
        setActiveGroupId(nextActiveId);
        localStorage.setItem("sb_active_id", nextActiveId);
      }
    } else if (activeGroupId !== "") {
      setActiveGroupId("");
      localStorage.setItem("sb_active_id", "");
    }
  }, [groups, unlockedGroupIds, isLeader, activeGroupId]);

  const handleGroupChange = (groupId: string) => {
    setActiveGroupId(groupId);
    localStorage.setItem("sb_active_id", groupId);
  };

  const handleAddGroup = async (name: string, targetPerPerson: number, description?: string, passcode?: string): Promise<{ success: boolean; error?: string }> => {
    const trimmedPasscode = passcode?.trim();
    if (trimmedPasscode) {
      const isDuplicate = groups.some(
        (g) => g.passcode && g.passcode.trim().toLowerCase() === trimmedPasscode.toLowerCase()
      );
      if (isDuplicate) {
        return { success: false, error: "รหัสผ่านกลุ่มนี้ถูกใช้งานแล้ว กรุณาใช้รหัสอื่นที่ไม่ซ้ำกัน" };
      }
    }

    const newGroupId = `g-${Date.now()}`;
    const createdAt = new Date().toISOString();
    const safeTarget = Math.max(1, roundBaht(toAmount(targetPerPerson)));
    const newGroup: Group = {
      id: newGroupId,
      name,
      targetAmountPerMember: safeTarget,
      description: description || "",
      passcode: trimmedPasscode || "",
      createdAt,
      ruleHistory: [
        {
          effectiveFrom: createdAt,
          targetAmountPerMember: safeTarget,
          lateFeePerWeek: 0,
          lateFeeMode: "flat",
          lateFeeIncrement: 0,
          lateFeeUnit: "week",
          lateFeeDays: [1],
        },
      ],
    };

    try {
      await setDoc(doc(db, "groups", newGroupId), newGroup);

      // Automatically unlock for creator
      setUnlockedGroupIds((prev) => {
        const next = prev.includes(newGroupId) ? prev : [...prev, newGroupId];
        localStorage.setItem("sb_unlocked_groups", JSON.stringify(next));
        return next;
      });

      // Track that the current user created this group
      setCreatedGroupIds((prev) => {
        const next = prev.includes(newGroupId) ? prev : [...prev, newGroupId];
        localStorage.setItem("sb_created_groups", JSON.stringify(next));
        return next;
      });

      setActiveGroupId(newGroupId);
      localStorage.setItem("sb_active_id", newGroupId);
      return { success: true };
    } catch (err: any) {
      console.error("Error creating group in Firestore:", err);
      return { success: false, error: "ไม่สามารถบันทึกข้อมูลไปยังระบบคลาวด์ได้" };
    }
  };

  const handleJoinGroupWithPasscode = async (
    passcode: string,
    targetGroupId?: string
  ): Promise<{ success: boolean; groupName?: string; error?: string }> => {
    const trimmed = passcode.trim();
    if (!trimmed) {
      return { success: false, error: "กรุณากรอกรหัสผ่านกลุ่มหรือชื่อก๊วน" };
    }
    const cleanInput = trimmed.toLowerCase();

    // 1. First search in local groups state
    let target = targetGroupId ? groups.find((g) => g.id === targetGroupId) : undefined;
    if (target) {
      const gPass = String(target.passcode || "").trim().toLowerCase();
      const gLead = String(target.leaderPasscode || "").trim().toLowerCase();
      const isMatch = (gPass && gPass === cleanInput) || (gLead && gLead === cleanInput) || (!gPass);
      if (!isMatch) {
        return { success: false, error: "รหัสผ่านไม่ถูกต้องสำหรับกลุ่มนี้" };
      }
    } else {
      target = groups.find((g) => {
        const gPass = String(g.passcode || "").trim().toLowerCase();
        const gLead = String(g.leaderPasscode || "").trim().toLowerCase();
        const gName = String(g.name || "").trim().toLowerCase();
        const gId = String(g.id || "").toLowerCase();

        // Exact match with passcode or leader passcode
        if (gPass && gPass === cleanInput) return true;
        if (gLead && gLead === cleanInput) return true;
        // Group ID match
        if (gId === cleanInput) return true;
        // Group name match if group is public or user provided exact name for public group
        if (gName === cleanInput && (!g.passcode || gPass === cleanInput)) return true;
        return false;
      });
    }

    if (target) {
      const isLeaderPasscode = Boolean(
        target.leaderPasscode && String(target.leaderPasscode).trim().toLowerCase() === cleanInput
      );

      // 1. Update unlocked groups state & localStorage
      const nextUnlocked = Array.from(new Set([...unlockedGroupIds, target.id]));
      setUnlockedGroupIds(nextUnlocked);
      localStorage.setItem("sb_unlocked_groups", JSON.stringify(nextUnlocked));

      // 2. If matched leader passcode, also grant creator/leader access
      let nextCreated = createdGroupIds;
      if (isLeaderPasscode) {
        nextCreated = Array.from(new Set([...createdGroupIds, target.id]));
        setCreatedGroupIds(nextCreated);
        localStorage.setItem("sb_created_groups", JSON.stringify(nextCreated));
      }

      // 3. Immediately set active group
      setActiveGroupId(target.id);
      localStorage.setItem("sb_active_id", target.id);

      // 4. Immediately persist unlocked state and active group to Firestore device record
      if (deviceId) {
        try {
          await setDoc(
            doc(db, "devices", deviceId),
            {
              id: deviceId,
              unlockedGroupIds: nextUnlocked,
              createdGroupIds: nextCreated,
              lastActiveGroupId: target.id,
              lastActiveAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
        } catch (err) {
          console.warn("Error saving unlocked group to Firestore device:", err);
        }
      }

      return { success: true, groupName: target.name };
    }

    return { success: false, error: "รหัสผ่านไม่ถูกต้อง หรือไม่พบกลุ่มนี้ในระบบ" };
  };

  const handleAddMember = async (name: string, nickname: string) => {
    const newMember: Member = {
      id: `m-${Date.now()}`,
      groupId: activeGroupId,
      name,
      nickname,
      createdAt: new Date().toISOString(),
      initialCarryover: 0,
    };

    try {
      await setDoc(doc(db, "members", newMember.id), newMember);
    } catch (err) {
      console.error("Error adding member:", err);
    }
  };

  const handleDeleteMember = async (memberId: string) => {
    const member = members.find((m) => m.id === memberId);
    const nickname = member ? member.nickname : "เพื่อนคนนี้";
    const associatedTxs = transactions.filter((t) => t.memberId === memberId && t.groupId === activeGroupId);

    if (associatedTxs.length > 0) {
      const confirmAll = confirm(
        `คุณต้องการลบรายชื่อ "${nickname}" พร้อมสลิปโอนเงินทั้งหมดของเขา (${associatedTxs.length} รายการ) ด้วยหรือไม่?\n\n- กด [ตกลง / OK] เพื่อลบทั้งรายชื่อและสลิปทั้งหมด\n- กด [ยกเลิก / Cancel] เพื่อเก็บสลิปไว้เป็นยอด "ไม่ระบุชื่อ" (ลบเฉพาะรายชื่อเพื่อน)`
      );
      
      try {
        if (confirmAll) {
          // Delete both member and transactions
          await deleteDoc(doc(db, "members", memberId));
          const batch = writeBatch(db);
          associatedTxs.forEach((tx) => {
            batch.delete(doc(db, "transactions", tx.id));
          });
          await batch.commit();
        } else {
          // Keep transactions but make them anonymous (unlinked)
          await deleteDoc(doc(db, "members", memberId));
          const batch = writeBatch(db);
          associatedTxs.forEach((tx) => {
            batch.update(doc(db, "transactions", tx.id), { memberId: "" });
          });
          await batch.commit();
        }
      } catch (err) {
        console.error("Error deleting member and associated transactions:", err);
      }
    } else {
      if (confirm(`คุณแน่ใจหรือไม่ว่าต้องการลบรายชื่อ "${nickname}"?`)) {
        try {
          await deleteDoc(doc(db, "members", memberId));
        } catch (err) {
          console.error("Error deleting member:", err);
        }
      }
    }
  };

  const handleResetGroupData = async () => {
    if (!activeGroupId) return;
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถรีเซ็ตหรือล้างข้อมูลยอดเงินได้");
      return;
    }
    setResetDataLoading(true);
    try {
      const groupTxs = transactions.filter((t) => t.groupId === activeGroupId);
      const batch = writeBatch(db);

      // 1. Delete all transactions in this group
      groupTxs.forEach((tx) => {
        batch.delete(doc(db, "transactions", tx.id));
      });

      // 2. Reset initialCarryover and customLateFee of all members in this group to 0
      const groupMembers = members.filter((m) => m.groupId === activeGroupId);
      groupMembers.forEach((m) => {
        batch.update(doc(db, "members", m.id), {
          initialCarryover: 0,
        });
      });

      // 3. Reset group creation date to now so that weekly cycles start fresh from current week
      batch.update(doc(db, "groups", activeGroupId), {
        createdAt: new Date().toISOString(),
      });

      await batch.commit();
      setShowResetDataModal(false);
      setShowEditGroupModal(false);
      alert("✓ ล้างประวัติสลิปและรีเซ็ตยอดเงินสะสมทั้งหมดเรียบร้อยแล้ว!\n(รายชื่อสมาชิกทุกคน ก๊วน และรหัสผ่านยังคงอยู่ตามเดิม)");
    } catch (err) {
      console.error("Error resetting group data:", err);
      alert("เกิดข้อผิดพลาดในการล้างข้อมูล กรุณาลองใหม่อีกครั้ง");
    } finally {
      setResetDataLoading(false);
    }
  };

  const handleRestoreStarterData = async () => {
    if (groups.length > 0 && !isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถคืนค่าระบบได้");
      return;
    }
    try {
      const res = await restoreStarterGroupData();
      setCreatedGroupIds((prev) => {
        const next = Array.from(new Set([...prev, res.groupId]));
        localStorage.setItem("sb_created_groups", JSON.stringify(next));
        return next;
      });
      setUnlockedGroupIds((prev) => {
        const next = Array.from(new Set([...prev, res.groupId]));
        localStorage.setItem("sb_unlocked_groups", JSON.stringify(next));
        return next;
      });
      setActiveGroupId(res.groupId);
      localStorage.setItem("sb_active_id", res.groupId);
      setShowEditGroupModal(false);
      setShowResetDataModal(false);
      alert(`✓ คืนค่าระบบและกู้คืน "${res.groupName}" พร้อมสมาชิกทั้ง 7 คนและประวัติสลิปย้อนหลังครบถ้วนเรียบร้อยแล้ว!`);
    } catch (err) {
      console.error("Error restoring starter data:", err);
      alert("เกิดข้อผิดพลาดในการคืนค่าระบบ กรุณาลองใหม่อีกครั้ง");
    }
  };

  const handleEditMember = async (
    memberId: string,
    name: string,
    nickname: string,
    newTotalPaid?: number,
    initialCarryover?: number,
    customLateFee?: number,
    discordUserId?: string,
    discordUsername?: string
  ) => {
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถแก้ไขข้อมูลและยอดเงินของสมาชิกได้");
      return;
    }
    try {
      const updateData: any = { name, nickname };
      if (initialCarryover !== undefined) {
        updateData.initialCarryover = initialCarryover;
      }
      if (customLateFee !== undefined && !isNaN(customLateFee)) {
        updateData.customLateFee = customLateFee;
      } else if (customLateFee === undefined) {
        updateData.customLateFee = deleteField();
      }
      if (discordUserId !== undefined) {
        if (discordUserId.trim()) {
          updateData.discordUserId = discordUserId.trim();
        } else {
          updateData.discordUserId = deleteField();
        }
      }
      if (discordUsername !== undefined) {
        if (discordUsername.trim()) {
          updateData.discordUsername = discordUsername.trim();
        } else {
          updateData.discordUsername = deleteField();
        }
      }
      await updateDoc(doc(db, "members", memberId), updateData);

      if (newTotalPaid !== undefined && Number.isFinite(toAmount(newTotalPaid))) {
        const memberTxs = transactions.filter((t) => t.memberId === memberId && t.groupId === activeGroupId);
        const currentTotalPaid = roundBaht(memberTxs.reduce((sum, t) => sum + toAmount(t.amount), 0));
        const targetTotalPaid = roundBaht(toAmount(newTotalPaid));
        const difference = roundBaht(targetTotalPaid - currentTotalPaid);

        if (Math.abs(difference) >= 0.01) {
          const currentWeekStartMs = getMondayOfDate(new Date()).getTime();
          const existingCurrentWeekAdminTx = memberTxs.find(
            (tx) =>
              !tx.isAiParsed &&
              tx.bank === "ปรับปรุงยอดโดยแอดมิน" &&
              parseTxDateTime(tx).getTime() >= currentWeekStartMs
          );

          if (existingCurrentWeekAdminTx) {
            const updatedAmount = roundBaht(toAmount(existingCurrentWeekAdminTx.amount) + difference);
            if (Math.abs(updatedAmount) < 0.01) {
              await deleteDoc(doc(db, "transactions", existingCurrentWeekAdminTx.id));
            } else {
              await updateDoc(doc(db, "transactions", existingCurrentWeekAdminTx.id), {
                amount: updatedAmount,
                notes: `แอดมินปรับปรุงยอดเงินสะสม (รวมล่าสุด ฿${targetTotalPaid.toLocaleString("th-TH")})`,
              });
            }
          } else {
            const newTransaction: Transaction = {
              id: `t-${Date.now()}`,
              groupId: activeGroupId,
              memberId,
              amount: difference,
              date: getBangkokDateString(),
              time: getBangkokTimeString(),
              bank: "ปรับปรุงยอดโดยแอดมิน",
              senderNameText: name,
              isAiParsed: false,
              notes: `แอดมินปรับปรุงยอดเงินสะสม (฿${currentTotalPaid.toLocaleString("th-TH")} → ฿${targetTotalPaid.toLocaleString("th-TH")})`,
              createdAt: new Date().toISOString(),
            };
            await setDoc(doc(db, "transactions", newTransaction.id), newTransaction);
          }
        }
      }
    } catch (err) {
      console.error("Error editing member:", err);
    }
  };

  const handleUpdateGroupLateFee = async (
    lateFeePerWeek: number,
    lateFeeNote: string,
    lateFeeMode: LateFeeMode = "flat",
    lateFeeIncrement: number = 0,
    lateFeeUnit: LateFeeUnit = "week",
    lateFeeIncrementUnit?: LateFeeUnit,
    lateFeeDays?: number[]
  ) => {
    if (!activeGroupId) return;
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถแก้ไขค่าปรับของกลุ่มได้");
      return;
    }
    try {
      const existingGroup = groups.find((g) => g.id === activeGroupId);
      const safeLateFee = Math.max(0, roundBaht(toAmount(lateFeePerWeek)));
      const safeIncrement = lateFeeMode === "progressive" ? Math.max(0, roundBaht(toAmount(lateFeeIncrement))) : 0;
      const safeIncrementUnit: LateFeeUnit =
        lateFeeMode === "progressive" && (lateFeeIncrementUnit === "day" || lateFeeIncrementUnit === "week")
          ? lateFeeIncrementUnit
          : lateFeeUnit;
      const safeDays = normalizeLateFeeDays(
        lateFeeDays ?? existingGroup?.lateFeeDays,
        lateFeeUnit,
        lateFeeMode === "progressive" ? safeIncrementUnit : undefined
      );
      const isSpecialRule =
        lateFeeMode === "progressive" ||
        lateFeeUnit === "day" ||
        safeDays.length !== 1 ||
        safeDays[0] !== 1;
      const nowIso = new Date().toISOString();

      const { ruleHistory, financialRuleChanged } = buildUpdatedRuleHistory(
        existingGroup,
        {
          targetAmountPerMember: existingGroup?.targetAmountPerMember ?? 200,
          lateFeePerWeek: safeLateFee,
          lateFeeMode,
          lateFeeIncrement: safeIncrement,
          lateFeeUnit,
          lateFeeIncrementUnit: safeIncrementUnit,
          lateFeeDays: safeDays,
        },
        nowIso
      );

      const lateFeeEffectiveFrom = isSpecialRule
        ? (financialRuleChanged || !existingGroup?.lateFeeEffectiveFrom ? nowIso : existingGroup.lateFeeEffectiveFrom)
        : deleteField();

      await updateDoc(doc(db, "groups", activeGroupId), {
        lateFeePerWeek: safeLateFee,
        lateFeeMode,
        lateFeeIncrement: safeIncrement,
        lateFeeUnit,
        lateFeeIncrementUnit: safeIncrementUnit,
        lateFeeDays: safeDays,
        lateFeeEffectiveFrom,
        ruleHistory,
        lateFeeNote,
      });
    } catch (err) {
      console.error("Error updating group late fee:", err);
    }
  };

  // Adjust Group Total Money directly
  const handleUpdateGroupTotalMoney = async (newTotal: number, reason?: string) => {
    if (!activeGroupId) return;
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถปรับปรุงยอดเงินรวมของกลุ่มได้");
      return;
    }
    try {
      // Calculate current total cleanly
      const currentTotal = roundBaht(activeTransactions.reduce((sum, t) => sum + toAmount(t.amount), 0));
      const targetTotal = roundBaht(toAmount(newTotal));
      const difference = roundBaht(targetTotal - currentTotal);

      if (Math.abs(difference) < 0.01) {
        return;
      }

      const newTx: Omit<Transaction, "id"> = {
        groupId: activeGroupId,
        memberId: "",
        amount: difference,
        date: getBangkokDateString(),
        time: getBangkokTimeString(),
        bank: "ปรับปรุงยอดเงินตอนนี้",
        senderNameText: reason || "แก้ไขยอดเงินตอนนี้",
        isAiParsed: false,
        notes: reason || `แก้ไขยอดเงินตอนนี้ (ยอดใหม่: ฿${targetTotal.toLocaleString("th-TH")})`,
        createdAt: new Date().toISOString(),
      };

      await addDoc(collection(db, "transactions"), newTx);
    } catch (err) {
      console.error("Error updating group total money:", err);
      alert("เกิดข้อผิดพลาดในการปรับปรุงยอดเงินกลุ่ม กรุณาลองใหม่อีกครั้ง");
    }
  };

  // Update custom late fee for a specific member directly
  const handleUpdateMemberCustomLateFee = async (memberId: string, customLateFee: number | undefined) => {
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถตั้งค่าปรับเฉพาะบุคคลได้");
      return;
    }
    try {
      if (customLateFee !== undefined && !isNaN(customLateFee) && customLateFee >= 0) {
        await updateDoc(doc(db, "members", memberId), {
          customLateFee: customLateFee,
        });
      } else {
        await updateDoc(doc(db, "members", memberId), {
          customLateFee: deleteField(),
        });
      }
    } catch (err) {
      console.error("Error updating member custom late fee:", err);
      alert("เกิดข้อผิดพลาดในการตั้งค่าปรับเฉพาะบุคคล");
    }
  };

  const handleDeleteTransaction = async (txId: string) => {
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถลบรายการโอนเงินได้");
      return;
    }
    if (confirm("คุณแน่ใจหรือไม่ว่าต้องการลบรายการโอนเงินนี้?")) {
      try {
        await deleteDoc(doc(db, "transactions", txId));
      } catch (err) {
        console.error("Error deleting transaction:", err);
      }
    }
  };

  const handleEditTransaction = async (
    txId: string,
    amount: number,
    memberId: string,
    bank: string,
    notes?: string,
    date?: string,
    time?: string
  ) => {
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถแก้ไขรายการโอนเงินได้");
      return;
    }
    const safeAmount = roundBaht(toAmount(amount));
    if (!Number.isFinite(safeAmount) || safeAmount === 0) {
      alert("จำนวนเงินต้องไม่เป็น 0 บาท");
      return;
    }
    try {
      const existingTx = transactions.find((t) => t.id === txId);
      const normalizedDate = normalizeDateString(date) || existingTx?.date || getBangkokDateString();
      const normalizedTime = (time || "").trim() || existingTx?.time || getBangkokTimeString();
      await updateDoc(doc(db, "transactions", txId), {
        amount: safeAmount,
        memberId,
        bank: (bank || "").trim() || existingTx?.bank || "เงินสด",
        notes: notes || "",
        date: normalizedDate,
        time: normalizedTime,
      });
    } catch (err) {
      console.error("Error editing transaction:", err);
    }
  };

  // Send Discord webhook notification when a transaction is added
  const sendDiscordTransactionNotification = async (params: {
    txId?: string;
    txObj?: Transaction;
    memberId: string;
    amount: number;
    bank: string;
    date: string;
    time: string;
    notes?: string;
    isAiParsed: boolean;
    hasSlipImage: boolean;
    slipImageUrl?: string;
    overrideMemberNickname?: string;
    overrideMemberName?: string;
  }) => {
    const currentGroup = groups.find((g) => g.id === activeGroupId);
    if (!currentGroup) return;

    const member = members.find((m) => m.id === params.memberId);
    const memberNickname = params.overrideMemberNickname || member?.nickname || "สมาชิก";
    const memberName = params.overrideMemberName || member?.name || memberNickname;

    const effectiveTx: Transaction = params.txObj || {
      id: params.txId || `tx-temp-${Date.now()}`,
      groupId: activeGroupId,
      memberId: params.memberId,
      amount: roundBaht(toAmount(params.amount)),
      date: params.date,
      time: params.time,
      bank: params.bank,
      senderNameText: memberName,
      isAiParsed: params.isAiParsed,
      createdAt: new Date().toISOString(),
    };

    const groupTransactions = [
      ...transactions.filter((t) => t.groupId === currentGroup.id && t.id !== effectiveTx.id),
      effectiveTx,
    ];

    const target = roundBaht(toAmount(currentGroup.targetAmountPerMember));
    const memberCalc = calculateMemberCarryover(
      params.memberId,
      groupTransactions,
      target,
      currentGroup.createdAt || new Date().toISOString(),
      currentGroup.lateFeePerWeek || 0,
      member?.initialCarryover || 0,
      member?.customLateFee,
      getGroupLateFeeOptions(currentGroup)
    );
    const newTotal = memberCalc.totalPaidAllTime;
    const weeklyAvailable = memberCalc.currentWeekStatus.available;
    const weeklyDeficit = memberCalc.currentWeekStatus.deficit;
    const progressPercent = target > 0
      ? Math.max(0, Math.min(100, Math.round((weeklyAvailable / target) * 100)))
      : 0;

    // -------------------------------------------------------------
    // 1. Webhook 1: แจ้งเตือนสลิป & ธุรกรรม (Transaction Slip Alert)
    // -------------------------------------------------------------
    const hasSlipWebhook = Boolean(currentGroup.discordWebhookUrl?.trim());
    const isSlipWebhookEnabled = currentGroup.discordWebhookEnabled ?? hasSlipWebhook;
    const allowNotifySlip = params.isAiParsed
      ? currentGroup.discordNotifyOnSlip !== false
      : currentGroup.discordNotifyOnManualTx !== false;

    if (hasSlipWebhook && isSlipWebhookEnabled && allowNotifySlip) {
      try {
        const { ok, error } = await safeFetchJson("/api/discord/notify-transaction", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            webhookUrl: currentGroup.discordWebhookUrl,
            groupName: currentGroup.name,
            memberNickname,
            memberName,
            amount: effectiveTx.amount,
            bank: params.bank,
            date: params.date,
            time: params.time,
            notes: params.notes,
            method: params.isAiParsed ? "AI สแกนสลิป" : "บันทึกด้วยมือ",
            memberTotalPaid: newTotal,
            targetAmount: target,
            progressPercent,
            weeklyAvailable,
            weeklyDeficit,
            hasSlipImage: params.hasSlipImage,
            slipImageUrl: currentGroup.discordSendSlipImage !== false ? params.slipImageUrl : undefined,
          }),
        });

        if (!ok) {
          console.warn("[DISCORD] Server notification failed, fallback to direct webhook post...", error);
          // Direct browser fallback to webhook
          const embed = {
            title: "💸 มีการบันทึกยอดเงินเข้าใหม่!",
            description: `ก๊วน **${currentGroup.name}**\n👤 ผู้โอน: **${memberNickname}**${memberName && memberName !== memberNickname ? ` (${memberName})` : ""}\n💰 ยอดเงิน: **${effectiveTx.amount.toLocaleString("th-TH")} บาท**\n🏦 บัญชี: ${params.bank || "-"}\n📅 วันเวลา: ${params.date} ${params.time}`,
            color: 0x10B981,
            fields: [
              { name: "📊 สถานะสัปดาห์นี้", value: weeklyDeficit <= 0 ? `ครบถ้วน ฿${target.toLocaleString("th-TH")} (${progressPercent}%)` : `฿${Math.max(0, weeklyAvailable).toLocaleString("th-TH")} / ฿${target.toLocaleString("th-TH")} (${progressPercent}% • ค้าง ฿${weeklyDeficit.toLocaleString("th-TH")})`, inline: true },
              { name: "🏆 สะสมทั้งหมด", value: `${newTotal.toLocaleString("th-TH")} บาท`, inline: true },
              { name: "📝 บันทึกโดย", value: params.isAiParsed ? "🤖 AI สแกนสลิป" : "✍️ บันทึกด้วยมือ", inline: true },
            ],
            footer: { text: "Group Money Tracker • Direct Notification" },
            timestamp: new Date().toISOString(),
          };
          fetch(currentGroup.discordWebhookUrl!.trim(), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              username: "Group Money Bot",
              avatar_url: "https://cdn-icons-png.flaticon.com/512/9028/9028031.png",
              embeds: [embed],
            }),
          }).catch((directErr) => console.warn("[DISCORD] Direct webhook send also failed:", directErr));
        } else {
          console.log("[DISCORD] Successfully notified Discord webhook!");
        }
      } catch (err) {
        console.warn("[DISCORD] Error sending Discord notification:", err);
      }
    }

    // -------------------------------------------------------------
    // 2. Webhook 2: แจ้งเตือนยอดค้าง (Overdue Balances Alert on Transfer)
    // -------------------------------------------------------------
    const hasOverdueWebhook = Boolean(currentGroup.discordOverdueWebhookUrl?.trim());
    const isOverdueWebhookEnabled = currentGroup.discordOverdueWebhookEnabled ?? hasOverdueWebhook;
    const allowOverdueOnTransfer = currentGroup.discordOverdueNotifyOnTransfer ?? true;

    if (hasOverdueWebhook && isOverdueWebhookEnabled && allowOverdueOnTransfer) {
      try {
        const groupMembers = members.filter((m) => m.groupId === currentGroup.id);

        const customNote = `💸 **${memberNickname}** โอนเงินเข้ากลุ่ม **+฿${effectiveTx.amount.toLocaleString("th-TH")} บาท** (${params.isAiParsed ? "🤖 AI สแกนสลิป" : "✍️ บันทึกการโอน"})`;

        const { ok, error } = await safeFetchJson("/api/discord/notify-overdue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            webhookUrl: currentGroup.discordOverdueWebhookUrl,
            groupId: currentGroup.id,
            period: "current",
            customTitle: `💸 อัปเดตยอดค้าง: มีการโอนเงินเข้าใหม่! (${currentGroup.name})`,
            customNote,
            mentionText: currentGroup.discordOverdueMentionText,
            group: currentGroup,
            members: groupMembers,
            transactions: groupTransactions,
          }),
        });

        if (!ok) {
          console.warn("[DISCORD Overdue] Server notify-overdue failed, fallback to direct dispatch:", error);
          const overdueEmbed = createClientOverdueEmbed(currentGroup, groupMembers, groupTransactions, "current");
          overdueEmbed.description = `💸 **อัปเดตยอดค้าง: มีการโอนเงินเข้าใหม่!**\n🎉 **${memberNickname}** โอนเงินจำนวน **+฿${effectiveTx.amount.toLocaleString("th-TH")} บาท**\n\n${overdueEmbed.description || ""}`;

          await sendDiscordOverdueWebhookDirect(
            currentGroup.discordOverdueWebhookUrl!.trim(),
            currentGroup.name,
            overdueEmbed,
            currentGroup.discordOverdueMentionText
          );
        } else {
          console.log("[DISCORD Overdue] Successfully notified overdue webhook about new transfer!");
        }
      } catch (overdueErr) {
        console.warn("[DISCORD Overdue] Error sending overdue update on transfer:", overdueErr);
      }
    }
  };

  // Handle successful Slip Reading (Gemini AI or custom manual matching)
  const handleSlipUploadSuccess = async (
    parsed: ParsedSlipResult,
    memberId: string,
    createMemberName: string | null,
    createMemberNickname: string | null,
    slipImageUrl?: string | null
  ) => {
    if (!activeGroupId) return;
    const safeAmount = roundBaht(toAmount(parsed.amount));
    if (!Number.isFinite(safeAmount) || safeAmount <= 0) {
      alert("กรุณาระบุจำนวนเงินโอนที่ถูกต้อง (มากกว่า 0 บาท)");
      return;
    }

    let finalMemberId = memberId;

    try {
      // Check if we need to create a new member first
      if (memberId === "new" && createMemberName && createMemberNickname) {
        const newMemberId = `m-${Date.now()}`;
        const newMember: Member = {
          id: newMemberId,
          groupId: activeGroupId,
          name: createMemberName,
          nickname: createMemberNickname,
          createdAt: new Date().toISOString(),
        };
        await setDoc(doc(db, "members", newMemberId), newMember);
        finalMemberId = newMemberId;
      }

      const normalizedDate = normalizeDateString(parsed.date) || getBangkokDateString();
      const normalizedTime = (parsed.time || "").trim() || getBangkokTimeString();
      const newTransaction: Transaction = {
        id: `t-${Date.now()}`,
        groupId: activeGroupId,
        memberId: finalMemberId,
        amount: safeAmount,
        date: normalizedDate,
        time: normalizedTime,
        bank: (parsed.bank || "").trim() || "โอนเงินผ่านระบบธนาคาร",
        senderNameText: parsed.senderName,
        isAiParsed: true,
        notes: "สแกนสลิปโอนเงินด้วยระบบ AI อัตโนมัติ",
        createdAt: new Date().toISOString(),
        ...(slipImageUrl ? { slipImageUrl } : {}),
      };

      await setDoc(doc(db, "transactions", newTransaction.id), newTransaction);

      // Trigger Discord Webhook Notification in background
      sendDiscordTransactionNotification({
        txId: newTransaction.id,
        txObj: newTransaction,
        memberId: finalMemberId,
        amount: safeAmount,
        bank: newTransaction.bank,
        date: newTransaction.date,
        time: newTransaction.time,
        notes: "สแกนสลิปโอนเงินด้วยระบบ AI อัตโนมัติ",
        isAiParsed: true,
        hasSlipImage: !!slipImageUrl,
        slipImageUrl: slipImageUrl || undefined,
        overrideMemberNickname: createMemberNickname || undefined,
        overrideMemberName: createMemberName || undefined,
      });
    } catch (err) {
      console.error("Error in slip upload success handling:", err);
    }
  };

  const handleAddManualTransaction = async (
    amount: number,
    memberId: string,
    bank: string,
    notes?: string,
    slipImageUrl?: string
  ) => {
    if (!activeGroupId) return;
    if (!isLeader) {
      alert("เฉพาะหัวหน้าก๊วนเท่านั้นที่สามารถบันทึกยอดเงินแบบกรอกมือได้");
      return;
    }
    const safeAmount = roundBaht(toAmount(amount));
    if (!Number.isFinite(safeAmount) || safeAmount <= 0) {
      alert("กรุณาระบุจำนวนเงินที่ถูกต้อง (มากกว่า 0 บาท)");
      return;
    }
    const matchedMember = members.find((m) => m.id === memberId);
    const cleanBank = (bank || "").trim() || "เงินสด";
    const newTransaction: Transaction = {
      id: `t-${Date.now()}`,
      groupId: activeGroupId,
      memberId,
      amount: safeAmount,
      date: getBangkokDateString(),
      time: getBangkokTimeString(),
      bank: cleanBank,
      senderNameText: matchedMember ? matchedMember.name : "กรอกด้วยมือ",
      isAiParsed: false,
      notes: notes || "",
      createdAt: new Date().toISOString(),
      ...(slipImageUrl ? { slipImageUrl } : {}),
    };

    try {
      await setDoc(doc(db, "transactions", newTransaction.id), newTransaction);

      // Trigger Discord Webhook Notification in background
      sendDiscordTransactionNotification({
        txId: newTransaction.id,
        txObj: newTransaction,
        memberId,
        amount: safeAmount,
        bank: cleanBank,
        date: newTransaction.date,
        time: newTransaction.time,
        notes,
        isAiParsed: false,
        hasSlipImage: !!slipImageUrl,
        slipImageUrl: slipImageUrl || undefined,
      });
    } catch (err) {
      console.error("Error adding manual transaction:", err);
    }
  };

  const handleOnboardJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onboardCode.trim()) return;
    setOnboardLoading(true);
    setOnboardError("");
    try {
      const result = await handleJoinGroupWithPasscode(onboardCode, selectedOnboardGroup?.id);
      if (result.success) {
        setOnboardSuccess(result.groupName || selectedOnboardGroup?.name || "สำเร็จ");
        setOnboardError("");
        setOnboardCode("");
        setSelectedOnboardGroup(null);
        setTimeout(() => {
          setOnboardSuccess("");
        }, 3000);
      } else {
        setOnboardError(result.error || "ไม่พบกลุ่มหรือรหัสผ่านไม่ถูกต้อง");
        setOnboardSuccess("");
      }
    } catch (err: any) {
      setOnboardError("เกิดข้อผิดพลาดในการตรวจสอบรหัสผ่าน กรุณาลองใหม่อีกครั้ง");
    } finally {
      setOnboardLoading(false);
    }
  };

  const handleUpdateProfile = async (nickname: string, realName: string, emoji: string, memberId: string) => {
    let finalMemberId = memberId;

    if (memberId === "create_new" && activeGroupId) {
      const newMemberId = `m-${Date.now()}`;
      const newMember: Member = {
        id: newMemberId,
        groupId: activeGroupId,
        name: realName || nickname || "ฉันเอง",
        nickname: nickname || "ฉันเอง",
        createdAt: new Date().toISOString(),
      };
      try {
        await setDoc(doc(db, "members", newMemberId), newMember);
        finalMemberId = newMemberId;
      } catch (err) {
        console.error("Error creating member for profile:", err);
      }
    }

    setProfileNickname(nickname);
    setProfileRealName(realName);
    setProfileEmoji(emoji);
    setProfileMemberId(finalMemberId);

    localStorage.setItem("sb_profile_nickname", nickname);
    localStorage.setItem("sb_profile_realname", realName);
    localStorage.setItem("sb_profile_emoji", emoji);
    localStorage.setItem("sb_profile_member_id", finalMemberId);

    // If linked to an existing member, update that member's name & nickname in database
    if (finalMemberId && finalMemberId !== "create_new") {
      try {
        await updateDoc(doc(db, "members", finalMemberId), {
          nickname,
          name: realName || nickname
        });
      } catch (err) {
        console.error("Error updating linked member:", err);
      }
    }
  };

  const handleSyncDevice = async (targetDeviceId: string): Promise<{ success: boolean; error?: string }> => {
    const cleaned = targetDeviceId.trim().toUpperCase();
    if (!cleaned || !/^[A-Z0-9_-]{3,40}$/.test(cleaned)) {
      return { success: false, error: "กรุณาระบุรหัสอุปกรณ์ให้ถูกต้อง (อย่างน้อย 3 ตัวอักษร)" };
    }
    try {
      const snap = await getDoc(doc(db, "devices", cleaned));
      if (!snap.exists()) {
        return { success: false, error: "ไม่พบรหัสอุปกรณ์นี้ในระบบ กรุณาตรวจสอบอีกครั้ง" };
      }
      const data = snap.data();
      const mergedCreated = Array.from(
        new Set([...createdGroupIds, ...(Array.isArray(data.createdGroupIds) ? data.createdGroupIds : [])])
      );
      const mergedUnlocked = Array.from(
        new Set([...unlockedGroupIds, ...(Array.isArray(data.unlockedGroupIds) ? data.unlockedGroupIds : []), ...mergedCreated])
      );

      setCreatedGroupIds(mergedCreated);
      setUnlockedGroupIds(mergedUnlocked);
      localStorage.setItem("sb_created_groups", JSON.stringify(mergedCreated));
      localStorage.setItem("sb_unlocked_groups", JSON.stringify(mergedUnlocked));

      const nextActive = data.lastActiveGroupId || activeGroupId || mergedUnlocked[0] || "";
      if (nextActive) {
        setActiveGroupId(String(nextActive));
        localStorage.setItem("sb_active_id", String(nextActive));
      }
      if (data.profileNickname) {
        setProfileNickname(String(data.profileNickname));
        localStorage.setItem("sb_profile_nickname", String(data.profileNickname));
      }
      if (data.profileRealName) {
        setProfileRealName(String(data.profileRealName));
        localStorage.setItem("sb_profile_realname", String(data.profileRealName));
      }
      if (data.profileEmoji) {
        setProfileEmoji(String(data.profileEmoji));
        localStorage.setItem("sb_profile_emoji", String(data.profileEmoji));
      }
      if (data.profileMemberId) {
        setProfileMemberId(String(data.profileMemberId));
        localStorage.setItem("sb_profile_member_id", String(data.profileMemberId));
      }

      setDeviceId(cleaned);
      localStorage.setItem("sb_device_id", cleaned);
      return { success: true };
    } catch (err) {
      console.error("Error syncing device:", err);
      return { success: false, error: "ไม่สามารถดึงข้อมูลจากรหัสเครื่องได้ในขณะนี้" };
    }
  };

  const handleChangeDeviceId = async (newId: string): Promise<{ success: boolean; error?: string }> => {
    const trimmed = newId.trim().toUpperCase();
    if (!trimmed) {
      return { success: false, error: "กรุณาระบุรหัสจำเครื่องที่ถูกต้อง" };
    }
    if (trimmed.length < 3 || !/^[A-Z0-9_-]{3,40}$/.test(trimmed)) {
      return { success: false, error: "รหัสจำเครื่องต้องมีอย่างน้อย 3 ตัวอักษร (ตัวอักษรภาษาอังกฤษ ตัวเลข _ หรือ -)" };
    }

    try {
      setDeviceId(trimmed);
      localStorage.setItem("sb_device_id", trimmed);
      await setDoc(
        doc(db, "devices", trimmed),
        {
          id: trimmed,
          createdGroupIds,
          unlockedGroupIds,
          lastActiveGroupId: activeGroupId,
          profileNickname,
          profileRealName,
          profileEmoji,
          profileMemberId,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      return { success: true };
    } catch (err) {
      console.error("Error changing device key:", err);
      return { success: false, error: "เกิดข้อผิดพลาดในการตั้งรหัสจำเครื่อง" };
    }
  };

  const handleDeleteActiveGroup = async () => {
    if (!activeGroupId) return;

    try {
      // Find all members of this group
      const groupMembers = members.filter((m) => m.groupId === activeGroupId);
      // Find all transactions of this group
      const groupTxs = transactions.filter((t) => t.groupId === activeGroupId);

      const batch = writeBatch(db);

      // Delete group members
      groupMembers.forEach((member) => {
        batch.delete(doc(db, "members", member.id));
      });

      // Delete group transactions
      groupTxs.forEach((tx) => {
        batch.delete(doc(db, "transactions", tx.id));
      });

      // Delete the group itself
      batch.delete(doc(db, "groups", activeGroupId));

      await batch.commit();

      // Prevent the demo-group from auto-regenerating if the user chose to delete it to start real usage
      if (activeGroupId === "demo-group") {
        localStorage.setItem("sb_demo_dismissed", "true");
      }

      // Clean up local tracking
      const updatedCreatedGroupIds = createdGroupIds.filter((id) => id !== activeGroupId);
      const updatedUnlockedGroupIds = unlockedGroupIds.filter((id) => id !== activeGroupId);

      setCreatedGroupIds(updatedCreatedGroupIds);
      setUnlockedGroupIds(updatedUnlockedGroupIds);
      localStorage.setItem("sb_created_groups", JSON.stringify(updatedCreatedGroupIds));
      localStorage.setItem("sb_unlocked_groups", JSON.stringify(updatedUnlockedGroupIds));

      // Choose next active group
      const updatedGroups = groups.filter((g) => g.id !== activeGroupId);
      const visibleGroupsAfterDelete = updatedGroups.filter((g) => {
        if (updatedCreatedGroupIds.includes(g.id)) return true;
        if (!g.passcode) return true;
        return updatedUnlockedGroupIds.includes(g.id);
      });

      const nextActiveId = visibleGroupsAfterDelete[0]?.id || "";
      setActiveGroupId(nextActiveId);
      localStorage.setItem("sb_active_id", nextActiveId);
    } catch (err) {
      console.error("Error deleting active group from Firestore:", err);
    }
  };

  const handleEditGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeGroupId) return;
    if (!editGroupName.trim()) {
      setEditGroupError("กรุณาระบุชื่อกลุ่ม");
      return;
    }
    if (!editTargetAmount || editTargetAmount <= 0) {
      setEditGroupError("กรุณาระบุยอดเงินเป้าหมายต่อคนที่ถูกต้อง (มากกว่า 0 บาท)");
      return;
    }

    try {
      const existingGroup = groups.find((g) => g.id === activeGroupId);
      const safeTargetAmount = Math.max(1, roundBaht(toAmount(editTargetAmount)));
      const safeLateFeePerWeek = Math.max(0, roundBaht(toAmount(editLateFeePerWeek)));
      const nextIncrement =
        editLateFeeMode === "progressive" ? Math.max(0, roundBaht(toAmount(editLateFeeIncrement))) : 0;
      const nextIncrementUnit: LateFeeUnit =
        editLateFeeMode === "progressive" ? editLateFeeIncrementUnit : editLateFeeUnit;
      const nextLateFeeDays = normalizeLateFeeDays(
        editLateFeeDays,
        editLateFeeUnit,
        editLateFeeMode === "progressive" ? nextIncrementUnit : undefined
      );
      const isSpecialRule =
        editLateFeeMode === "progressive" ||
        editLateFeeUnit === "day" ||
        nextLateFeeDays.length !== 1 ||
        nextLateFeeDays[0] !== 1;
      const nowIso = new Date().toISOString();

      const { ruleHistory, financialRuleChanged } = buildUpdatedRuleHistory(
        existingGroup,
        {
          targetAmountPerMember: safeTargetAmount,
          lateFeePerWeek: safeLateFeePerWeek,
          lateFeeMode: editLateFeeMode,
          lateFeeIncrement: nextIncrement,
          lateFeeUnit: editLateFeeUnit,
          lateFeeIncrementUnit: nextIncrementUnit,
          lateFeeDays: nextLateFeeDays,
        },
        nowIso
      );

      const nextEffectiveFrom = isSpecialRule
        ? (financialRuleChanged || !existingGroup?.lateFeeEffectiveFrom ? nowIso : existingGroup.lateFeeEffectiveFrom)
        : deleteField();

      const groupRef = doc(db, "groups", activeGroupId);
      await setDoc(
        groupRef,
        {
          name: editGroupName.trim(),
          targetAmountPerMember: safeTargetAmount,
          lateFeePerWeek: safeLateFeePerWeek,
          lateFeeMode: editLateFeeMode,
          lateFeeIncrement: nextIncrement,
          lateFeeUnit: editLateFeeUnit,
          lateFeeIncrementUnit: nextIncrementUnit,
          lateFeeDays: nextLateFeeDays,
          lateFeeEffectiveFrom: nextEffectiveFrom,
          ruleHistory,
          lateFeeNote: editLateFeeNote.trim(),
          description: editGroupDesc.trim(),
          passcode: editGroupPasscode.trim(),
          leaderPasscode: editLeaderPasscode.trim(),
          coLeaders: editCoLeadersInput
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          discordWebhookUrl: editDiscordWebhookUrl.trim(),
          discordWebhookEnabled: editDiscordWebhookEnabled,
          discordNotifyOnSlip: editDiscordNotifyOnSlip,
          discordNotifyOnManualTx: editDiscordNotifyOnManualTx,
          discordSendSlipImage: editDiscordSendSlipImage,
          discordOverdueWebhookUrl: editDiscordOverdueWebhookUrl.trim(),
          discordOverdueWebhookEnabled: editDiscordOverdueWebhookEnabled,
          discordOverdueAutoSchedule: editDiscordOverdueAutoSchedule,
          discordOverdueScheduleSlots: editDiscordOverdueScheduleSlots,
          discordOverdueNotifyOnTransfer: editDiscordOverdueNotifyOnTransfer,
          discordOverdueMentionText: editDiscordOverdueMentionText.trim(),
          discordBotToken: editDiscordBotToken.trim(),
          discordBotEnabled: editDiscordBotEnabled,
          discordChannelId: editDiscordChannelId.trim(),
        },
        { merge: true }
      );

      // If bot is enabled and token is present, connect automatically
      if (editDiscordBotEnabled && editDiscordBotToken.trim()) {
        safeFetchJson("/api/discord/bot/connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            groupId: activeGroupId,
            botToken: editDiscordBotToken.trim(),
            channelId: editDiscordChannelId.trim() || undefined,
          }),
        }).catch(() => {});
      } else if (!editDiscordBotEnabled) {
        safeFetchJson("/api/discord/bot/disconnect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ groupId: activeGroupId }),
        }).catch(() => {});
      }

      setEditGroupSuccess(true);
      setEditGroupError("");
      setTimeout(() => {
        setShowEditGroupModal(false);
        setEditGroupSuccess(false);
      }, 1000);
    } catch (err) {
      console.error("Error updating group:", err);
      setEditGroupError("เกิดข้อผิดพลาดในการบันทึกข้อมูลกลุ่ม");
    }
  };

  const handleTestDiscordWebhook = async () => {
    if (!editDiscordWebhookUrl.trim()) {
      setDiscordTestResult({ success: false, message: "กรุณาระบุ Discord Webhook URL ก่อนกดทดสอบ" });
      return;
    }
    setDiscordTesting(true);
    setDiscordTestResult(null);
    try {
      const { ok, data, error } = await safeFetchJson<{ success: boolean; message?: string; error?: string }>(
        "/api/discord/test",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            webhookUrl: editDiscordWebhookUrl.trim(),
            groupName: editGroupName.trim() || activeGroup?.name || "ก๊วนออมเงิน",
          }),
        }
      );

      if (!ok || !data?.success) {
        // Fallback to direct client-side test if server returned error or is unreachable
        try {
          const direct = await testDiscordWebhookDirect(
            editDiscordWebhookUrl.trim(),
            editGroupName.trim() || activeGroup?.name || "ก๊วนออมเงิน"
          );
          if (direct.success) {
            setDiscordTestResult({
              success: true,
              message: "ส่งข้อความทดสอบสำเร็จตรงไปยัง Discord Webhook เรียบร้อยแล้ว! 🎉",
            });
            return;
          }
        } catch (directErr: any) {
          console.warn("Direct webhook send error:", directErr);
        }

        setDiscordTestResult({
          success: false,
          message: data?.error || error || "ส่งข้อความไม่สำเร็จ โปรดตรวจสอบ Webhook URL",
        });
      } else {
        setDiscordTestResult({
          success: true,
          message: data.message || "ส่งข้อความทดสอบสำเร็จ! ตรวจสอบในห้อง Discord ได้ทันที",
        });
      }
    } catch (err: any) {
      setDiscordTestResult({
        success: false,
        message: err.message || "เกิดข้อผิดพลาดในการเชื่อมต่อไปยัง Discord",
      });
    } finally {
      setDiscordTesting(false);
    }
  };

  const handleTestDiscordOverdueWebhook = async () => {
    if (!editDiscordOverdueWebhookUrl.trim()) {
      setDiscordOverdueTestResult({
        success: false,
        message: "กรุณาระบุ Webhook URL สำหรับแจ้งเตือนยอดค้างก่อนกดทดสอบ",
      });
      return;
    }
    setDiscordOverdueTesting(true);
    setDiscordOverdueTestResult(null);
    try {
      const { ok, data, error } = await safeFetchJson<{ success: boolean; message?: string; error?: string }>(
        "/api/discord/test",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            webhookUrl: editDiscordOverdueWebhookUrl.trim(),
            groupName: editGroupName.trim() || activeGroup?.name || "ก๊วนออมเงิน",
            webhookType: "overdue",
          }),
        }
      );

      if (!ok || !data?.success) {
        // Fallback to direct client-side test
        try {
          const direct = await testDiscordOverdueWebhookDirect(
            editDiscordOverdueWebhookUrl.trim(),
            editGroupName.trim() || activeGroup?.name || "ก๊วนออมเงิน"
          );
          if (direct.success) {
            setDiscordOverdueTestResult({
              success: true,
              message: "ส่งข้อความทดสอบแจ้งเตือนยอดค้างตรงไปยัง Discord Webhook สำเร็จแล้ว! 🎉",
            });
            return;
          }
        } catch (directErr: any) {
          console.warn("Direct overdue webhook send error:", directErr);
        }

        setDiscordOverdueTestResult({
          success: false,
          message: data?.error || error || "ส่งข้อความไม่สำเร็จ โปรดตรวจสอบ Webhook URL แจ้งเตือนยอดค้าง",
        });
      } else {
        setDiscordOverdueTestResult({
          success: true,
          message: data.message || "ส่งข้อความทดสอบแจ้งเตือนยอดค้างสำเร็จ! ตรวจสอบในห้อง Discord ได้ทันที",
        });
      }
    } catch (err: any) {
      setDiscordOverdueTestResult({
        success: false,
        message: err.message || "เกิดข้อผิดพลาดในการเชื่อมต่อไปยัง Discord",
      });
    } finally {
      setDiscordOverdueTesting(false);
    }
  };

  const handleBroadcastOverdueList = async (
    period: "current" | "previous" = "current",
    customWebhookUrl?: string
  ) => {
    const targetWebhookUrl = (
      customWebhookUrl ||
      editDiscordOverdueWebhookUrl ||
      activeGroup?.discordOverdueWebhookUrl ||
      ""
    ).trim();

    if (!targetWebhookUrl) {
      setDiscordOverdueBroadcastResult({
        success: false,
        message: "กรุณาระบุ Webhook URL แจ้งเตือนยอดค้างก่อนกดส่งแจ้งเตือน",
      });
      return;
    }

    const currentGroup = groups.find((g) => g.id === activeGroupId);
    if (!currentGroup) return;

    setDiscordOverdueBroadcasting(true);
    setDiscordOverdueBroadcastResult(null);

    const groupMembers = members.filter((m) => m.groupId === activeGroupId);
    const groupTxs = transactions.filter((t) => t.groupId === activeGroupId);

    try {
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        message?: string;
        embed?: any;
        error?: string;
      }>("/api/discord/notify-overdue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          webhookUrl: targetWebhookUrl,
          groupId: activeGroupId,
          period,
          mentionText:
            editDiscordOverdueMentionText.trim() ||
            currentGroup.discordOverdueMentionText ||
            undefined,
          group: currentGroup,
          members: groupMembers,
          transactions: groupTxs,
        }),
      });

      if (!ok || !data?.success) {
        // Fallback to direct client-side notification
        try {
          const checkEmbed = createClientOverdueEmbed(
            currentGroup,
            groupMembers,
            groupTxs,
            period
          );
          await sendDiscordOverdueWebhookDirect(
            targetWebhookUrl,
            currentGroup.name,
            checkEmbed,
            editDiscordOverdueMentionText.trim() || currentGroup.discordOverdueMentionText
          );
          setDiscordOverdueBroadcastResult({
            success: true,
            message: `ส่งรายงานรายชื่อยอดค้าง (${period === "previous" ? "อาทิตย์ก่อน" : "รอบปัจจุบัน"}) ไปยัง Discord Webhook สำเร็จแล้ว! 🎉`,
          });
          return;
        } catch (directErr: any) {
          console.warn("Direct send overdue webhook error:", directErr);
        }

        setDiscordOverdueBroadcastResult({
          success: false,
          message: data?.error || error || "ไม่สามารถส่งแจ้งเตือนยอดค้างไปยัง Discord ได้",
        });
      } else {
        setDiscordOverdueBroadcastResult({
          success: true,
          message:
            data.message ||
            `ส่งรายงานรายชื่อยอดค้าง (${period === "previous" ? "อาทิตย์ก่อน" : "รอบปัจจุบัน"}) เข้า Discord เรียบร้อยแล้ว! 🎉`,
        });
      }
    } catch (err: any) {
      setDiscordOverdueBroadcastResult({
        success: false,
        message: err.message || "เกิดข้อผิดพลาดในการส่งแจ้งเตือนยอดค้าง",
      });
    } finally {
      setDiscordOverdueBroadcasting(false);
    }
  };

  const handleConnectDiscordBot = async () => {
    if (!editDiscordBotToken.trim()) {
      setDiscordTestResult({ success: false, message: "กรุณาระบุ Discord Bot Token ก่อนกดเชื่อมต่อ" });
      return;
    }
    setDiscordBotConnecting(true);
    setDiscordTestResult(null);
    try {
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        botUsername?: string;
        message?: string;
        error?: string;
      }>("/api/discord/bot/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupId: activeGroupId,
          botToken: editDiscordBotToken.trim(),
          channelId: editDiscordChannelId.trim() || undefined,
        }),
      });

      if (!ok || !data?.success) {
        setDiscordTestResult({
          success: false,
          message:
            data?.error ||
            error ||
            "เชื่อมต่อ Discord Bot ไม่สำเร็จ โปรดตรวจสอบ Bot Token และสิทธิ์ Privileged Gateway Intents (Message Content Intent)",
        });
      } else {
        setDiscordBotStatus({ isConnected: true, botUsername: data.botUsername });
        setDiscordTestResult({
          success: true,
          message: data.message || `เชื่อมต่อ Discord Bot สำเร็จในชื่อ @${data.botUsername}! พร้อมตอบคำสั่งในห้อง Discord แล้ว`,
        });
      }
    } catch (err: any) {
      setDiscordTestResult({
        success: false,
        message: err.message || "เกิดข้อผิดพลาดในการเชื่อมต่อบอท",
      });
    } finally {
      setDiscordBotConnecting(false);
    }
  };

  const handleDisconnectDiscordBot = async () => {
    try {
      await safeFetchJson("/api/discord/bot/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupId: activeGroupId }),
      });
      setDiscordBotStatus({ isConnected: false });
      setDiscordTestResult({ success: true, message: "ตัดการเชื่อมต่อ Discord Bot เรียบร้อยแล้ว" });
    } catch (err) {}
  };

  const handleRunDiscordCommand = async (command: string, sendToWebhook = false) => {
    if (!activeGroupId) return;
    setCommandPreviewCmd(command);
    setCommandPreviewLoading(true);
    setCommandSendSuccess(null);
    try {
      const { ok, data, error } = await safeFetchJson<any>("/api/discord/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupId: activeGroupId,
          command,
          sendToWebhook,
          group: activeGroup,
          members: members.filter((m) => m.groupId === activeGroupId),
          transactions: transactions.filter((t) => t.groupId === activeGroupId),
        }),
      });
      if (ok && data?.success && data.embed) {
        setCommandPreviewData(data.embed);
        if (sendToWebhook) {
          if (data.webhookResult?.sent) {
            setCommandSendSuccess(`ส่งผลลัพธ์คำสั่ง "${command}" ไปยังห้อง Discord สำเร็จแล้ว! 🎉`);
          } else {
            setCommandSendSuccess(`ไม่สามารถส่งเข้า Webhook ได้: ${data.webhookResult?.error || "โปรดตรวจสอบ Webhook URL"}`);
          }
        }
      } else {
        setCommandSendSuccess(`เกิดข้อผิดพลาดในการรันคำสั่ง: ${data?.error || error || "ไม่สามารถประมวลผลคำสั่งได้"}`);
      }
    } catch (err: any) {
      console.error("Error previewing command:", err);
      setCommandSendSuccess(`เกิดข้อผิดพลาด: ${err.message || "ไม่สามารถประมวลผลคำสั่งได้"}`);
    } finally {
      setCommandPreviewLoading(false);
    }
  };

  const handleClaimLeader = async (e: React.FormEvent) => {
    e.preventDefault();
    setClaimLeaderError("");
    setClaimLeaderSuccess(false);
    const currentGroup = groups.find((g) => g.id === activeGroupId);
    if (!currentGroup) return;

    const inputCode = claimLeaderPasscodeInput.trim().toLowerCase();
    const groupPass = String(currentGroup.passcode || "").trim().toLowerCase();
    const leadPass = String(currentGroup.leaderPasscode || "").trim().toLowerCase();

    if (!leadPass && !groupPass) {
      const next = Array.from(new Set([...createdGroupIds, currentGroup.id]));
      setCreatedGroupIds(next);
      localStorage.setItem("sb_created_groups", JSON.stringify(next));
      if (deviceId) {
        setDoc(doc(db, "devices", deviceId), { createdGroupIds: next }, { merge: true }).catch(() => {});
      }
      setClaimLeaderSuccess(true);
      return;
    }

    if (
      (leadPass && inputCode === leadPass) ||
      (groupPass && inputCode === groupPass)
    ) {
      const next = Array.from(new Set([...createdGroupIds, currentGroup.id]));
      setCreatedGroupIds(next);
      localStorage.setItem("sb_created_groups", JSON.stringify(next));
      if (deviceId) {
        setDoc(doc(db, "devices", deviceId), { createdGroupIds: next }, { merge: true }).catch(() => {});
      }
      setClaimLeaderSuccess(true);
      setClaimLeaderPasscodeInput("");
    } else {
      setClaimLeaderError("รหัสผ่านหัวหน้ากลุ่มไม่ถูกต้อง กรุณาตรวจสอบรหัสใหม่อีกครั้ง");
    }
  };

  const openGroupSettingsModal = () => {
    const group = groups.find((g) => g.id === activeGroupId);
    if (!group) return;
    setEditGroupName(group.name);
    setEditTargetAmount(group.targetAmountPerMember);
    const initialFirstUnit: LateFeeUnit = group.lateFeeUnit === "day" ? "day" : "week";
    const initialIncrementUnit: LateFeeUnit =
      group.lateFeeIncrementUnit === "day" || group.lateFeeIncrementUnit === "week"
        ? group.lateFeeIncrementUnit
        : initialFirstUnit;
    const initialMode: LateFeeMode = group.lateFeeMode === "progressive" ? "progressive" : "flat";
    setEditLateFeePerWeek(group.lateFeePerWeek || 0);
    setEditLateFeeMode(initialMode);
    setEditLateFeeIncrement(group.lateFeeIncrement || 0);
    setEditLateFeeUnit(initialFirstUnit);
    setEditLateFeeIncrementUnit(initialIncrementUnit);
    setEditLateFeeDays(
      normalizeLateFeeDays(
        group.lateFeeDays,
        initialFirstUnit,
        initialMode === "progressive" ? initialIncrementUnit : undefined
      )
    );
    setEditLateFeeNote(group.lateFeeNote || "");
    setEditGroupDesc(group.description || "");
    setEditGroupPasscode(group.passcode || "");
    setEditLeaderPasscode(group.leaderPasscode || "");
    setEditCoLeadersInput((group.coLeaders || []).join(", "));
    setEditDiscordWebhookUrl(group.discordWebhookUrl || "");
    setEditDiscordWebhookEnabled(group.discordWebhookEnabled ?? false);
    setEditDiscordNotifyOnSlip(group.discordNotifyOnSlip ?? true);
    setEditDiscordNotifyOnManualTx(group.discordNotifyOnManualTx ?? true);
    setEditDiscordSendSlipImage(group.discordSendSlipImage ?? true);
    setEditDiscordOverdueWebhookUrl(group.discordOverdueWebhookUrl || "");
    setEditDiscordOverdueWebhookEnabled(group.discordOverdueWebhookEnabled ?? false);
    setEditDiscordOverdueAutoSchedule(group.discordOverdueAutoSchedule ?? true);
    const initialSlots =
      Array.isArray(group.discordOverdueScheduleSlots) && group.discordOverdueScheduleSlots.length > 0
        ? group.discordOverdueScheduleSlots
        : DEFAULT_SCHEDULED_SLOTS;
    setEditDiscordOverdueScheduleSlots(initialSlots);
    setEditDiscordOverdueNotifyOnTransfer(group.discordOverdueNotifyOnTransfer ?? true);
    setEditDiscordOverdueMentionText(group.discordOverdueMentionText || "");
    setDiscordOverdueTestResult(null);
    setDiscordOverdueBroadcastResult(null);
    setEditDiscordBotToken(group.discordBotToken || "");
    setEditDiscordBotEnabled(group.discordBotEnabled ?? false);
    setEditDiscordChannelId(group.discordChannelId || "");
    setDiscordTestResult(null);
    setCommandPreviewCmd(null);
    setCommandPreviewData(null);
    setCommandSendSuccess(null);

    // Check bot connection status
    safeFetchJson<any>(`/api/discord/bot/status/${group.id}`)
      .then(({ ok, data }) => {
        if (ok && data?.success) {
          setDiscordBotStatus({ isConnected: data.isConnected, botUsername: data.botUsername });
        }
      })
      .catch(() => {});

    setEditGroupError("");
    setEditGroupSuccess(false);
    setClaimLeaderError("");
    setClaimLeaderSuccess(false);
    setClaimLeaderPasscodeInput("");
    setShowEditGroupModal(true);
  };

  // Filter members and transactions by current active group
  const activeMembers = members.filter((m) => m.groupId === activeGroupId);

  const activeTransactions = transactions.filter((t) => t.groupId === activeGroupId);

  const activeGroup = groups.find((g) => g.id === activeGroupId);

  // Computed summary stats for Overview & Navigation Tabs
  const totalAmountCollected = roundBaht(activeTransactions.reduce((sum, t) => sum + toAmount(t.amount), 0));

  const memberOverdueStats = useMemo(() => {
    if (!activeGroup) return { totalDebt: 0, overdueMembersCount: 0, fullyPaidCount: 0 };
    let debt = 0;
    let overdueCount = 0;
    let fullyPaid = 0;

    activeMembers.forEach((member) => {
      const carry = calculateMemberCarryover(
        member.id,
        activeTransactions,
        activeGroup.targetAmountPerMember,
        activeGroup.createdAt || new Date().toISOString(),
        activeGroup.lateFeePerWeek || 0,
        member.initialCarryover || 0,
        member.customLateFee,
        getGroupLateFeeOptions(activeGroup)
      );
      if (carry.currentWeekStatus.deficit > 0) {
        debt = roundBaht(debt + carry.currentWeekStatus.deficit);
        overdueCount++;
      } else {
        fullyPaid++;
      }
    });

    return { totalDebt: debt, overdueMembersCount: overdueCount, fullyPaidCount: fullyPaid };
  }, [activeMembers, activeTransactions, activeGroup]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans" id="app-root">
      {/* Header Stat Board */}
      <Header
        groups={groups}
        unlockedGroupIds={unlockedGroupIds}
        activeGroupId={activeGroupId}
        onGroupChange={handleGroupChange}
        onAddGroup={handleAddGroup}
        onJoinGroupWithPasscode={handleJoinGroupWithPasscode}
        members={activeMembers}
        transactions={activeTransactions}
        isLeader={isLeader}
        createdGroupIds={createdGroupIds}
        deviceId={deviceId}
        onSyncDevice={handleSyncDevice}
        onChangeDeviceId={handleChangeDeviceId}
        profileNickname={profileNickname}
        profileRealName={profileRealName}
        profileEmoji={profileEmoji}
        profileMemberId={profileMemberId}
        onUpdateProfile={handleUpdateProfile}
        onOpenGroupSettings={openGroupSettingsModal}
        onUpdateGroupTotalMoney={handleUpdateGroupTotalMoney}
        editTotalTrigger={editCurrentBalanceNonce}
        currentTheme={currentTheme}
        onChangeTheme={handleChangeTheme}
      />

      {/* Main Content Body */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 md:px-6 py-8" id="main-content">
        {firestoreQuotaExceeded && !quotaBannerDismissed && (
          <div className="mb-5 bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex items-start justify-between gap-3 text-xs text-amber-200 shadow-lg">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1 leading-relaxed">
                <p className="font-bold text-amber-300">
                  โควตาการอ่านข้อมูล Firestore รายวันเต็มชั่วคราว (กำลังแสดงข้อมูลแคชล่าสุด)
                </p>
                <p className="text-amber-200/80">
                  โควตาฟรีรายวันจะรีเซ็ตอัตโนมัติในวันถัดไป (ระบบได้ปรับลดการเช็คเบื้องหลังเพื่อป้องกันโควตาเต็มซ้ำแล้ว) หรือตรวจสอบการอัปเกรดได้ที่{" "}
                  <a
                    href="https://console.firebase.google.com/project/charismatic-tempest-jn50x/firestore/databases/ai-studio-groupmonny-d4903458-7068-46d5-b42d-842f16808e01/data?openUpgradeDialog=true"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-semibold text-amber-300 hover:text-amber-100"
                  >
                    Firebase Console
                  </a>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setQuotaBannerDismissed(true)}
              className="p-1 text-amber-300/70 hover:text-amber-100 rounded-lg hover:bg-amber-500/10 transition cursor-pointer shrink-0"
              aria-label="ปิดการแจ้งเตือน"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {activeGroup ? (
          <div className="space-y-6">
            {/* Group Administration & Information Control Board */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-6 shadow-xl" id="group-admin-board">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                
                {/* Left side: Info & Sharing */}
                <div className="flex-1 space-y-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg md:text-xl font-sans font-bold text-slate-100 flex items-center gap-2">
                      <span>{activeGroup.name}</span>
                    </h2>
                    <span className="text-[11px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full font-bold">
                      เป้าหมาย: ฿{activeGroup.targetAmountPerMember.toLocaleString("th-TH")} / คน
                    </span>
                  </div>

                  <p className="text-xs text-slate-400 leading-relaxed max-w-2xl font-sans">
                    <strong className="text-slate-300">รายละเอียดกลุ่ม: </strong>
                    {activeGroup.description || "ไม่มีรายละเอียดคำอธิบายกลุ่ม"}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 border-t border-slate-800/60">
                    {activeGroup.passcode ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-400 font-sans flex items-center gap-1">
                          <Key className="w-3.5 h-3.5 text-amber-400" /> แชร์รหัสกลุ่มให้เพื่อนร่วมก๊วน:
                        </span>
                        <div className="bg-slate-950/80 border border-slate-800 rounded-xl px-2.5 py-1 flex items-center gap-2 text-xs font-mono">
                          <span className="text-amber-400 font-bold tracking-wider">{activeGroup.passcode}</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(activeGroup.passcode || "");
                              setCopiedGroupPasscode(true);
                              setTimeout(() => setCopiedGroupPasscode(false), 2000);
                            }}
                            className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-emerald-400 transition cursor-pointer"
                            title="คัดลอกรหัสเข้ากลุ่ม"
                          >
                            {copiedGroupPasscode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-xs text-slate-500 font-sans">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-600 animate-pulse" />
                        <span>กลุ่มก๊วนนี้เป็นสาธารณะ ไม่จำเป็นต้องใช้รหัสผ่านในการค้นหา</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Right side: Admin Management (For Leader / Non-leader views) */}
                <div className="shrink-0 md:pl-6 md:border-l md:border-slate-800/80">
                  {isLeader ? (
                    <div className="flex flex-col items-start md:items-end justify-center space-y-2.5">
                      <div className="flex items-center gap-1.5 text-xs text-amber-400 font-bold bg-amber-400/5 px-3 py-1.5 rounded-xl border border-amber-400/10 shadow-sm font-sans">
                        <Crown className="w-4 h-4 text-amber-400 shrink-0" />
                        <span>👑 คุณเป็นหัวหน้ากลุ่มก๊วนนี้</span>
                      </div>
                      <p className="text-[11px] text-slate-400 text-left md:text-right leading-relaxed max-w-xs font-sans">
                        คุณคือผู้ดูแลก๊วนนี้ สามารถตั้งค่าเป้าหมาย ค่าปรับล่าช้า และแอดหัวหน้ากลุ่มได้ที่ปุ่มฟันเฟือง
                      </p>
                      <div className="flex flex-wrap md:justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={openGroupSettingsModal}
                          className="flex items-center gap-1.5 px-3.5 py-2 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 hover:border-amber-500/50 rounded-xl text-xs font-sans font-bold transition duration-200 cursor-pointer shadow-sm"
                        >
                          <Settings className="w-3.5 h-3.5 text-amber-400" />
                          <span>⚙️ ตั้งค่า / แอดหัวหน้ากลุ่ม</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col items-start md:items-end justify-center space-y-2">
                      <div className="flex items-center gap-1.5 text-xs text-emerald-400 font-semibold bg-emerald-500/5 px-3 py-1.5 rounded-xl border border-emerald-500/10 shadow-sm font-sans">
                        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>คุณคือสมาชิกกลุ่มก๊วนนี้</span>
                      </div>
                      <p className="text-[11px] text-slate-500 text-left md:text-right leading-relaxed max-w-xs font-sans">
                        ต้องการสิทธิ์หัวหน้ากลุ่มหรือแก้ไขตั้งค่า? กดปุ่มฟันเฟืองเพื่อกรอกรหัสแอดหัวหน้ากลุ่มได้เลยครับ
                      </p>
                      <button
                        type="button"
                        onClick={openGroupSettingsModal}
                        className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-amber-400 border border-amber-500/30 hover:border-amber-500/50 rounded-xl text-xs font-sans font-bold transition duration-200 cursor-pointer shadow-sm mt-1"
                      >
                        <Settings className="w-3.5 h-3.5 text-amber-400" />
                        <span>⚙️ ตั้งค่า / แอดหัวหน้ากลุ่ม</span>
                      </button>
                    </div>
                  )}
                </div>

              </div>
            </div>

            {/* Page Navigation Bar (แบ่งหน้าชัดเจน ไม่รวมอยู่หน้าเดียวกัน) */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-1.5 shadow-lg backdrop-blur-md" id="page-tabs-bar">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSelectPage("uploader")}
                  className={`flex items-center justify-center gap-2 py-3 px-3 rounded-xl font-sans font-bold text-xs md:text-sm transition-all cursor-pointer ${
                    activePage === "uploader"
                      ? "bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20 scale-[1.01]"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/80"
                  }`}
                  id="tab-btn-uploader"
                >
                  <Sparkles className={`w-4 h-4 shrink-0 ${activePage === "uploader" ? "text-slate-950" : "text-emerald-400"}`} />
                  <span>📸 ตรวจสลิป</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPage("transactions")}
                  className={`flex items-center justify-center gap-2 py-3 px-3 rounded-xl font-sans font-bold text-xs md:text-sm transition-all cursor-pointer ${
                    activePage === "transactions"
                      ? "bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20 scale-[1.01]"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/80"
                  }`}
                  id="tab-btn-transactions"
                >
                  <Receipt className={`w-4 h-4 shrink-0 ${activePage === "transactions" ? "text-slate-950" : "text-emerald-400"}`} />
                  <span>🧾 ประวัติการโอน</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono font-bold ${
                      activePage === "transactions"
                        ? "bg-slate-950/25 text-slate-950"
                        : "bg-slate-800 text-slate-400 border border-slate-700/50"
                    }`}
                  >
                    {activeTransactions.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPage("members")}
                  className={`flex items-center justify-center gap-2 py-3 px-3 rounded-xl font-sans font-bold text-xs md:text-sm transition-all cursor-pointer ${
                    activePage === "members"
                      ? "bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20 scale-[1.01]"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/80"
                  }`}
                  id="tab-btn-members"
                >
                  <Users className={`w-4 h-4 shrink-0 ${activePage === "members" ? "text-slate-950" : "text-emerald-400"}`} />
                  <span>👥 สมาชิก & ยอดค้าง</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono font-bold ${
                      activePage === "members"
                        ? "bg-slate-950/25 text-slate-950"
                        : "bg-slate-800 text-slate-400 border border-slate-700/50"
                    }`}
                  >
                    {activeMembers.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPage("overview")}
                  className={`flex items-center justify-center gap-2 py-3 px-3 rounded-xl font-sans font-bold text-xs md:text-sm transition-all cursor-pointer ${
                    activePage === "overview"
                      ? "bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20 scale-[1.01]"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/80"
                  }`}
                  id="tab-btn-overview"
                >
                  <BarChart3 className={`w-4 h-4 shrink-0 ${activePage === "overview" ? "text-slate-950" : "text-emerald-400"}`} />
                  <span>📊 ภาพรวม & กราฟ</span>
                </button>
              </div>
            </div>

            {/* หน้า 1: 📸 หน้าตรวจสลิปโอนเงิน (Slip Uploader Page) */}
            {activePage === "uploader" && (
              <div className="space-y-6" id="page-uploader">
                <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-4 md:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-emerald-400" />
                      <span>หน้าตรวจสลิปโอนเงิน (สแกนและบันทึกยอดอัตโนมัติ)</span>
                    </h3>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      อัปโหลดรูปหรือถ่ายภาพสลิปธนาคาร ระบบ AI จะอ่านชื่อผู้โอน ยอดเงิน วันเวลา และจับคู่กับเพื่อนสมาชิกในกลุ่มให้ทันที
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSelectPage("transactions")}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-emerald-400 hover:text-emerald-300 border border-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      <span>ดูประวัติทั้งหมด ({activeTransactions.length})</span>
                    </button>
                  </div>
                </div>

                <div className="max-w-4xl mx-auto">
                  <SlipUploader
                    members={activeMembers}
                    existingTransactions={activeTransactions}
                    onUploadSuccess={handleSlipUploadSuccess}
                    activeGroupId={activeGroupId}
                    profileMemberId={profileMemberId}
                    profileRealName={profileRealName}
                    profileNickname={profileNickname}
                    onViewTransactions={() => handleSelectPage("transactions")}
                  />
                </div>
              </div>
            )}

            {/* หน้า 2: 🧾 หน้าประวัติการโอนเงิน (Transaction History Page) */}
            {activePage === "transactions" && (
              <div className="space-y-6" id="page-transactions">
                <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-4 md:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                      <Receipt className="w-4 h-4 text-emerald-400" />
                      <span>หน้าประวัติการโอนเงิน (Transaction Ledger)</span>
                    </h3>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      รายการสลิปและยอดโอนทั้งหมดของกลุ่มก๊วน จัดเรียงแบบหน้าต่างการ์ด (Window Tiles) หรือตาราง พร้อมค้นหาและแก้ไขได้
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="px-3 py-1.5 bg-slate-950/80 border border-slate-800 rounded-xl text-xs font-mono">
                      <span className="text-slate-400 mr-1.5">รวมเงินโอน:</span>
                      <span className="text-emerald-400 font-bold">฿{totalAmountCollected.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectPage("uploader")}
                      className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-xl text-xs transition flex items-center gap-1.5 cursor-pointer shadow-md shadow-emerald-500/10"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>สแกนสลิปใหม่</span>
                    </button>
                  </div>
                </div>

                <TransactionHistory
                  transactions={activeTransactions}
                  members={activeMembers}
                  onAddManualTransaction={handleAddManualTransaction}
                  onDeleteTransaction={handleDeleteTransaction}
                  onEditTransaction={handleEditTransaction}
                  isLeader={isLeader}
                  isGlobalLeader={isLeader}
                />
              </div>
            )}

            {/* หน้า 3: 👥 หน้ารายชื่อสมาชิกและยอดค้างชำระ (Members Page) */}
            {activePage === "members" && (
              <div className="space-y-6" id="page-members">
                <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-4 md:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
                      <Users className="w-4 h-4 text-emerald-400" />
                      <span>หน้ารายชื่อสมาชิก & ยอดค้างชำระ (Members Ledger)</span>
                    </h3>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      ติดตามยอดจ่ายเงินของเพื่อนแต่ละคน ยอดค้างสะสม ค่าปรับ และส่งแจ้งเตือนยอดค้างเข้า Discord ได้ทันที
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="px-3 py-1.5 bg-slate-950/80 border border-slate-800 rounded-xl text-xs font-mono">
                      <span className="text-slate-400 mr-1.5">ค้างจ่ายรวม:</span>
                      <span className={memberOverdueStats.totalDebt > 0 ? "text-rose-400 font-bold" : "text-emerald-400 font-bold"}>
                        {memberOverdueStats.totalDebt > 0 ? `฿${memberOverdueStats.totalDebt.toLocaleString("th-TH")}` : "ไม่มีค้าง"}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectPage("uploader")}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-emerald-400 hover:text-emerald-300 border border-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-sm"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>สแกนสลิป</span>
                    </button>
                  </div>
                </div>

                <MemberManager
                  members={activeMembers}
                  transactions={activeTransactions}
                  targetAmountPerMember={activeGroup.targetAmountPerMember}
                  lateFeePerWeek={activeGroup.lateFeePerWeek || 0}
                  lateFeeMode={activeGroup.lateFeeMode || "flat"}
                  lateFeeIncrement={activeGroup.lateFeeIncrement || 0}
                  lateFeeUnit={activeGroup.lateFeeUnit || "week"}
                  lateFeeIncrementUnit={activeGroup.lateFeeIncrementUnit || activeGroup.lateFeeUnit || "week"}
                  lateFeeDays={activeGroup.lateFeeDays}
                  lateFeeEffectiveFrom={activeGroup.lateFeeEffectiveFrom}
                  ruleHistory={activeGroup.ruleHistory}
                  lateFeeNote={activeGroup.lateFeeNote || ""}
                  groupCreatedAt={activeGroup.createdAt}
                  onAddMember={handleAddMember}
                  onDeleteMember={handleDeleteMember}
                  onEditMember={handleEditMember}
                  onUpdateMemberCustomLateFee={handleUpdateMemberCustomLateFee}
                  onUpdateLateFee={handleUpdateGroupLateFee}
                  onOpenGroupSettings={openGroupSettingsModal}
                  onRequestEditGroupTotal={() => setEditCurrentBalanceNonce((n) => n + 1)}
                  onBroadcastOverdueToDiscord={() => {
                    if (activeGroup.discordOverdueWebhookUrl) {
                      handleBroadcastOverdueList("current");
                    } else {
                      openGroupSettingsModal();
                    }
                  }}
                  hasOverdueWebhook={Boolean(activeGroup.discordOverdueWebhookUrl)}
                  isLeader={isLeader}
                  isGlobalLeader={isLeader}
                  profileMemberId={profileMemberId}
                  profileEmoji={profileEmoji}
                  profileNickname={profileNickname}
                />
              </div>
            )}

            {/* หน้า 4: 📊 หน้าภาพรวมและกราฟสถิติ (Overview & Analytics Page) */}
            {activePage === "overview" && (
              <div className="space-y-6" id="page-overview">
                {/* Executive Metric Cards */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-sm">
                    <p className="text-xs text-slate-400 font-sans">🎯 เป้าหมายต่อคน</p>
                    <p className="text-xl font-bold font-mono text-emerald-400 mt-1">
                      ฿{activeGroup.targetAmountPerMember.toLocaleString("th-TH")}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 truncate">
                      รวมกลุ่ม: ฿{(activeGroup.targetAmountPerMember * activeMembers.length).toLocaleString("th-TH")}
                    </p>
                  </div>

                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-sm flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs text-slate-400 font-sans">💰 ยอดเงินตอนนี้</p>
                        <button
                          type="button"
                          onClick={() => {
                            if (isLeader) {
                              setEditCurrentBalanceNonce((n) => n + 1);
                            } else {
                              openGroupSettingsModal();
                            }
                          }}
                          className="px-2 py-0.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-lg text-[10px] font-sans font-semibold transition cursor-pointer flex items-center gap-1"
                          title={isLeader ? "แก้ไขยอดเงินตอนนี้" : "เข้าสู่โหมดหัวหน้าเพื่อแก้ไขยอดเงินตอนนี้"}
                        >
                          <Pencil className="w-2.5 h-2.5" />
                          <span>แก้ไข</span>
                        </button>
                      </div>
                      <p className="text-xl font-bold font-mono text-teal-400 mt-1">
                        ฿{totalAmountCollected.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                      </p>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">{activeTransactions.length} รายการโอน/ปรับยอด</p>
                  </div>

                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-sm">
                    <p className="text-xs text-slate-400 font-sans">👥 สมาชิกในกลุ่ม</p>
                    <p className="text-xl font-bold font-mono text-slate-100 mt-1">
                      {activeMembers.length} <span className="text-xs font-normal text-slate-400">คน</span>
                    </p>
                    <p className="text-[11px] text-emerald-400/90 mt-1">ชำระครบ {memberOverdueStats.fullyPaidCount} คน</p>
                  </div>

                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 shadow-sm">
                    <p className="text-xs text-slate-400 font-sans">⚠️ ยอดคงค้างชำระรวม</p>
                    <p className={`text-xl font-bold font-mono mt-1 ${memberOverdueStats.totalDebt > 0 ? "text-rose-400" : "text-emerald-400"}`}>
                      {memberOverdueStats.totalDebt > 0 ? `฿${memberOverdueStats.totalDebt.toLocaleString("th-TH")}` : "ไม่มีค้างชำระ"}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1">ค้างจ่าย {memberOverdueStats.overdueMembersCount} คน</p>
                  </div>
                </div>

                {/* Weekly Analytics Section */}
                <WeeklyChart transactions={activeTransactions} members={activeMembers} />

                {/* Quick Shortcuts to other pages */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => handleSelectPage("uploader")}
                    className="flex items-center justify-between p-4 bg-slate-900/90 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/40 rounded-2xl text-left transition group cursor-pointer shadow-sm"
                  >
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 bg-emerald-500/10 text-emerald-400 rounded-xl group-hover:scale-105 transition">
                        <Sparkles className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-sm font-bold text-slate-100 group-hover:text-emerald-300 transition">📸 ตรวจสลิปโอนเงิน</p>
                        <p className="text-xs text-slate-400">สแกนหรือแนบสลิปใหม่</p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-emerald-400 group-hover:translate-x-1 transition" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectPage("transactions")}
                    className="flex items-center justify-between p-4 bg-slate-900/90 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/40 rounded-2xl text-left transition group cursor-pointer shadow-sm"
                  >
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 bg-emerald-500/10 text-emerald-400 rounded-xl group-hover:scale-105 transition">
                        <Receipt className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-sm font-bold text-slate-100 group-hover:text-emerald-300 transition">🧾 ประวัติการโอนเงิน</p>
                        <p className="text-xs text-slate-400">{activeTransactions.length} รายการโอนเงิน</p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-emerald-400 group-hover:translate-x-1 transition" />
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectPage("members")}
                    className="flex items-center justify-between p-4 bg-slate-900/90 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/40 rounded-2xl text-left transition group cursor-pointer shadow-sm"
                  >
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 bg-emerald-500/10 text-emerald-400 rounded-xl group-hover:scale-105 transition">
                        <Users className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-sm font-bold text-slate-100 group-hover:text-emerald-300 transition">👥 สมาชิก & ยอดค้าง</p>
                        <p className="text-xs text-slate-400">{activeMembers.length} คนในก๊วน</p>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-emerald-400 group-hover:translate-x-1 transition" />
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-16 text-center max-w-lg mx-auto">
            <div className="p-4 bg-emerald-500/10 text-emerald-400 rounded-3xl border border-emerald-500/15 mb-6 shadow-inner animate-pulse">
              <Landmark className="w-12 h-12" />
            </div>
            <h2 className="text-xl font-bold font-sans tracking-tight mb-2">ยินดีต้อนรับสู่ก๊วนสลิปบัดดี้ (SlipBuddy) 👋</h2>
            <p className="text-sm text-slate-400 font-sans mb-8 leading-relaxed">
              คุณยังไม่ได้เลือกกลุ่ม หรือกลุ่มของคุณเป็นกลุ่มส่วนตัวที่ต้องใช้รหัสผ่านในการเข้าร่วม กรุณาเข้าร่วมกลุ่มด้วยรหัสผ่าน หรือสร้างกลุ่มใหม่ด้านบนเพื่อเริ่มต้น!
            </p>

            {groups.length > 0 && (
              <div className="w-full bg-slate-900/80 border border-slate-800 p-4 rounded-3xl mb-4 text-left shadow-lg">
                <p className="text-xs font-bold text-slate-300 mb-3 flex items-center gap-1.5">
                  <Landmark className="w-4 h-4 text-emerald-400" /> พบก๊วนในระบบ ({groups.length} กลุ่ม):
                </p>
                <div className="space-y-2">
                  {groups.map((g) => {
                    const isUnlocked = !g.passcode || unlockedGroupIds.includes(g.id) || createdGroupIds.includes(g.id);
                    return (
                      <div
                        key={g.id}
                        className="flex items-center justify-between p-3 bg-slate-950/80 border border-slate-800/80 rounded-2xl hover:border-emerald-500/40 transition"
                      >
                        <div className="min-w-0 pr-2">
                          <span className="text-sm font-bold text-slate-100 flex items-center gap-1.5 truncate">
                            {g.name}
                            {g.passcode ? (
                              <span className="text-[10px] bg-amber-500/15 border border-amber-500/30 text-amber-300 px-1.5 py-0.5 rounded font-mono shrink-0">
                                🔒 มีรหัส
                              </span>
                            ) : (
                              <span className="text-[10px] bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 px-1.5 py-0.5 rounded shrink-0">
                                สาธารณะ
                              </span>
                            )}
                          </span>
                          {g.description && <p className="text-xs text-slate-400 mt-0.5 truncate">{g.description}</p>}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (isUnlocked) {
                              setUnlockedGroupIds((prev) => Array.from(new Set([...prev, g.id])));
                              setActiveGroupId(g.id);
                            } else {
                              setSelectedOnboardGroup(g);
                              setOnboardCode("");
                              setOnboardError("");
                              const el = document.getElementById("onboard-passcode-input");
                              if (el) el.focus();
                            }
                          }}
                          className={`text-xs px-3.5 py-1.5 rounded-xl font-bold transition cursor-pointer shrink-0 ${
                            isUnlocked
                              ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                              : selectedOnboardGroup?.id === g.id
                              ? "bg-amber-500 text-slate-950 ring-2 ring-amber-400/50 font-bold"
                              : "bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30"
                          }`}
                        >
                          {isUnlocked ? "เข้าดูก๊วนนี้" : selectedOnboardGroup?.id === g.id ? "กำลังใส่รหัส..." : "ใส่รหัสเข้าก๊วน 🔒"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <form onSubmit={handleOnboardJoinSubmit} className="w-full bg-slate-900 border border-slate-800 p-6 rounded-3xl space-y-4 shadow-xl">
              <div className="text-left">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-400 flex items-center gap-1.5 font-sans">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      {selectedOnboardGroup
                        ? `ป้อนรหัสผ่านเพื่อเข้าดูก๊วน "${selectedOnboardGroup.name}"`
                        : "ป้อนรหัสผ่านเพื่อเข้าร่วมก๊วนเพื่อน"}
                    </span>
                  </label>
                  {selectedOnboardGroup && (
                    <button
                      type="button"
                      onClick={() => setSelectedOnboardGroup(null)}
                      className="text-[10px] text-amber-400 hover:text-amber-300 underline cursor-pointer"
                    >
                      ยกเลิกเลือกก๊วนนี้
                    </button>
                  )}
                </div>
                <input
                  id="onboard-passcode-input"
                  type="text"
                  required
                  value={onboardCode}
                  onChange={(e) => setOnboardCode(e.target.value)}
                  placeholder={
                    selectedOnboardGroup
                      ? `เช่น รหัสผ่านของก๊วน ${selectedOnboardGroup.name}`
                      : "เช่น รหัสผ่าน 4 หลัก หรือชื่อก๊วนที่หัวหน้ากลุ่มตั้งไว้"
                  }
                  className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-center text-base font-mono focus:outline-none focus:border-emerald-500 text-slate-100 transition shadow-inner"
                  autoFocus={Boolean(selectedOnboardGroup)}
                />
              </div>

              {onboardError && (
                <p className="text-xs text-rose-400 font-sans text-center bg-rose-500/10 border border-rose-500/20 py-1.5 px-2.5 rounded-lg">
                  ⚠️ {onboardError}
                </p>
              )}

              {onboardSuccess && (
                <p className="text-xs text-emerald-400 font-sans font-bold text-center bg-emerald-500/10 border border-emerald-500/20 py-1.5 px-2.5 rounded-lg">
                  🎉 เข้าร่วมก๊วน "{onboardSuccess}" สำเร็จ! กำลังพาเข้ากลุ่ม...
                </p>
              )}

              <button
                type="submit"
                disabled={onboardLoading || !onboardCode.trim()}
                className="w-full py-3 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 rounded-xl font-bold text-sm transition focus:outline-none shadow-md cursor-pointer flex items-center justify-center gap-2"
              >
                {onboardLoading ? (
                  <>
                    <div className="w-4 h-4 border-2 border-slate-950/30 border-t-slate-950 rounded-full animate-spin" />
                    <span>กำลังตรวจสอบรหัสผ่าน...</span>
                  </>
                ) : (
                  <>
                    <Key className="w-4 h-4" />
                    <span>
                      {selectedOnboardGroup
                        ? `ปลดล็อกก๊วน "${selectedOnboardGroup.name}"`
                        : "ค้นหาและเข้าร่วมก๊วน"}
                    </span>
                  </>
                )}
              </button>
            </form>

            <div className="mt-4 w-full">
              <button
                type="button"
                onClick={handleRestoreStarterData}
                className="w-full py-3 bg-slate-900 hover:bg-slate-800/90 border border-emerald-500/30 hover:border-emerald-500/60 text-emerald-300 hover:text-emerald-200 rounded-2xl font-bold text-xs transition shadow-lg cursor-pointer flex items-center justify-center gap-2"
              >
                <RotateCcw className="w-4 h-4 text-emerald-400" />
                <span>🔄 คืนค่าระบบ & กู้คืนก๊วนตัวอย่างเดิม (พร้อมสมาชิก 7 คน และสลิปย้อนหลัง)</span>
              </button>
            </div>

            <div className="mt-8 border-t border-slate-900 pt-6 w-full text-xs text-slate-500 font-sans">
              <p>💡 คำแนะนำสำหรับหัวหน้ากลุ่ม (Leader):</p>
              <p className="mt-1">
                คลิกปุ่ม <strong className="text-emerald-400">"หัวหน้ากลุ่ม"</strong> ด้านบนเพื่อยืนยันรหัสผ่านหัวหน้ากลุ่ม จากนั้นกดปุ่ม <strong className="text-emerald-400">"+ กลุ่มใหม่"</strong> เพื่อสร้างก๊วนแรกของคุณพร้อมกำหนดรหัสผ่านเข้ากลุ่ม
              </p>
            </div>
          </div>
        )}
      </main>

      {/* Footer copyright */}
      <footer className="w-full bg-slate-950 border-t border-slate-900 text-slate-600 py-6 text-center text-xs font-mono mt-12">
        <p>© 2026 SlipBuddy. สแกนสลิปยึดใจเพื่อน ตรวจจับสลิปด้วย AI ล้ำสมัย</p>
      </footer>

      {/* Main Delete Confirmation Modal */}
      <AnimatePresence>
        {showMainDeleteConfirm && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-[60]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-slate-800 border border-slate-700 rounded-3xl w-full max-w-md p-6 shadow-2xl text-slate-100"
            >
              <div className="flex items-center gap-3 mb-4 text-rose-400">
                <div className="p-3 bg-rose-500/10 rounded-2xl border border-rose-500/15">
                  <ShieldAlert className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-bold font-sans">ยืนยันลบเซิฟเวอร์นี้อย่างถาวร?</h3>
                  <p className="text-[11px] text-rose-400/80 font-mono mt-0.5 font-bold">PERMANENT DELETION</p>
                </div>
              </div>

              <div className="space-y-3 text-sm text-slate-300 font-sans mb-6">
                <p>
                  คุณกำลังจะลบเซิฟเวอร์กลุ่ม <strong className="text-rose-400 font-semibold">"{activeGroup?.name}"</strong> ออกจากฐานข้อมูลระบบคลาวด์อย่างถาวร
                </p>
                <div className="bg-rose-500/5 border border-rose-500/10 rounded-xl p-3 text-xs text-rose-300/90 space-y-1.5 leading-relaxed">
                  <p className="font-semibold text-rose-300">🚨 สิ่งที่จะเกิดขึ้นเมื่อลบ:</p>
                  <ul className="list-disc pl-4 space-y-1 text-slate-400">
                    <li>รายชื่อสมาชิกทุกคนในกลุ่มก๊วนนี้จะถูกลบทั้งหมด</li>
                    <li>ประวัติสลิปและการโอนเงินทั้งหมดจะถูกทำลาย</li>
                    <li>ลิงก์เข้ากลุ่มและรหัสผ่านจะไม่สามารถใช้งานได้อีกต่อไป</li>
                  </ul>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 font-sans">
                <button
                  type="button"
                  onClick={() => setShowMainDeleteConfirm(false)}
                  className="px-4 py-2.5 text-slate-400 hover:text-slate-200 transition text-sm font-medium cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setShowMainDeleteConfirm(false);
                    setShowEditGroupModal(false);
                    await handleDeleteActiveGroup();
                    setShowMainDeleteSuccess(true);
                  }}
                  className="px-5 py-2.5 bg-rose-500 hover:bg-rose-600 text-slate-100 rounded-xl font-bold text-sm transition shadow-lg shadow-rose-950/50 cursor-pointer"
                >
                  ใช่, ลบเซิฟเวอร์นี้
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Main Delete Success Modal */}
      <AnimatePresence>
        {showMainDeleteSuccess && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-[60]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-slate-800 border border-slate-700 rounded-3xl w-full max-w-sm p-6 shadow-2xl text-slate-100 text-center"
            >
              <div className="mx-auto w-12 h-12 bg-emerald-500/10 text-emerald-400 rounded-full flex items-center justify-center border border-emerald-500/20 mb-4">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-slate-100 font-sans mb-2">ลบข้อมูลเซิฟเวอร์เสร็จสิ้น!</h3>
              <p className="text-xs text-slate-400 font-sans mb-6 leading-relaxed">
                ระบบได้ดำเนินการลบข้อมูลกลุ่มและทำลายประวัติสลิปทั้งหมดออกจากฐานข้อมูลคลาวด์เรียบร้อยแล้วครับ 🚀
              </p>
              <button
                type="button"
                onClick={() => setShowMainDeleteSuccess(false)}
                className="w-full py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded-xl font-bold text-sm transition focus:outline-none cursor-pointer"
              >
                ตกลง
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Reset Group Data (Keep Members & Group) Confirmation Modal */}
      <AnimatePresence>
        {showResetDataModal && (
          <div className="fixed inset-0 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 z-[60]">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-slate-900 border border-rose-500/40 rounded-3xl w-full max-w-md p-6 shadow-2xl text-slate-100"
            >
              <div className="flex items-center gap-3 mb-4 text-rose-400">
                <div className="p-3 bg-rose-500/10 rounded-2xl border border-rose-500/20">
                  <RotateCcw className="w-6 h-6 animate-spin-slow" />
                </div>
                <div>
                  <h3 className="text-base font-bold font-sans text-rose-300">ล้างประวัติสลิปและยอดเงินทั้งหมด</h3>
                  <p className="text-xs text-slate-400 font-sans">รีเซ็ตยอดเงินสะสมกลับเป็น 0 บาท</p>
                </div>
              </div>

              <div className="space-y-3 bg-slate-950/80 border border-slate-800 rounded-2xl p-4 text-xs leading-relaxed text-slate-300 font-sans">
                <p className="font-semibold text-rose-400 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>คำเตือน: การกระทำนี้ไม่สามารถย้อนกลับได้</span>
                </p>
                <p>
                  ระบบจะทำการลบประวัติสลิปการโอนเงินทั้งหมดในก๊วนนี้ (
                  <span className="text-rose-300 font-bold">
                    {transactions.filter((t) => t.groupId === activeGroupId).length} รายการ
                  </span>
                  ) และรีเซ็ตยอดเงินสะสมของสมาชิกทุกคนกลับเป็น <span className="text-amber-300 font-bold">0 บาท</span> เพื่อเริ่มรอบใหม่
                </p>
                <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-[11px] text-emerald-300">
                  ✓ <span className="font-bold">ก๊วนยังอยู่</span>, <span className="font-bold">รายชื่อสมาชิกทุกคน ({activeMembers.length} คน) ยังอยู่</span>, และ <span className="font-bold">รหัสผ่านเดิมยังคงใช้งานได้ตามปกติ</span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 mt-6">
                <button
                  type="button"
                  onClick={() => setShowResetDataModal(false)}
                  disabled={resetDataLoading}
                  className="px-4 py-2.5 text-slate-400 hover:text-slate-200 transition text-xs font-medium cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={handleResetGroupData}
                  disabled={resetDataLoading}
                  className="px-5 py-2.5 bg-rose-500 hover:bg-rose-600 active:bg-rose-700 text-slate-100 rounded-xl font-bold text-xs transition shadow-lg shadow-rose-950/50 flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {resetDataLoading ? (
                    <>
                      <div className="w-4 h-4 border-2 border-slate-100/30 border-t-slate-100 rounded-full animate-spin" />
                      <span>กำลังล้างข้อมูล...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-4 h-4" />
                      <span>ยืนยันล้างข้อมูลและยอดเงิน</span>
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Leader & Settings Group Modal (Group Info, Late Fee, and Leader Access) */}
      <AnimatePresence>
        {showEditGroupModal && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-lg p-6 shadow-2xl text-slate-100 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between mb-5 pb-3 border-b border-slate-800">
                <div className="flex items-center gap-2.5 text-amber-400">
                  <div className="p-2 bg-amber-400/10 rounded-xl border border-amber-400/20">
                    <Settings className="w-5 h-5 animate-spin-slow" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold font-sans">ตั้งค่าก๊วน & จัดการสิทธิ์หัวหน้ากลุ่ม</h3>
                    <p className="text-[11px] text-slate-400 font-sans">
                      {isLeader ? "👑 โหมดผู้ดูแลก๊วน (Leader Mode)" : "🛡️ โหมดสมาชิก (Member View)"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowEditGroupModal(false)}
                  className="text-slate-400 hover:text-slate-200 transition text-sm font-bold cursor-pointer p-1"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-6 font-sans">
                {/* SECTION 1: Group Basic Settings (Leader Only) */}
                {isLeader ? (
                  <form onSubmit={handleEditGroupSubmit} className="space-y-4">
                    <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-4 space-y-4">
                      <h4 className="text-xs font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Pencil className="w-3.5 h-3.5 text-amber-400" />
                        <span>1. ตั้งค่าข้อมูลก๊วน & ยอดเป้าหมายสะสม</span>
                      </h4>

                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">
                          💰 ยอดเงินรวมเป้าหมายต่อคน (บาท / สัปดาห์) <span className="text-rose-400">*</span>
                        </label>
                        <input
                          type="number"
                          required
                          min={1}
                          value={editTargetAmount}
                          onChange={(e) => setEditTargetAmount(Number(e.target.value))}
                          placeholder="เช่น 200, 300, 500"
                          className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-sm font-mono focus:outline-none focus:border-amber-400 text-amber-400 font-bold transition shadow-inner"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            ชื่อกลุ่มก๊วน <span className="text-rose-400">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            value={editGroupName}
                            onChange={(e) => setEditGroupName(e.target.value)}
                            className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs focus:outline-none focus:border-emerald-500 text-slate-100 transition shadow-inner"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            รหัสผ่านเข้ากลุ่ม (Passcode)
                          </label>
                          <input
                            type="text"
                            value={editGroupPasscode}
                            onChange={(e) => setEditGroupPasscode(e.target.value)}
                            placeholder="เว้นว่างถ้าเป็นสาธารณะ"
                            className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-amber-400 text-amber-300 transition shadow-inner"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">
                          คำอธิบายรายละเอียดกลุ่ม (ไม่บังคับ)
                        </label>
                        <textarea
                          rows={2}
                          value={editGroupDesc}
                          onChange={(e) => setEditGroupDesc(e.target.value)}
                          placeholder="รายละเอียดก๊วนสะสมเงิน เช่น วัตถุประสงค์ หรือกติกาในกลุ่ม"
                          className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs focus:outline-none focus:border-emerald-500 text-slate-200 transition shadow-inner resize-none"
                        />
                      </div>
                    </div>

                    {/* SECTION 2: Late Payment Fee Rules */}
                    <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-4 space-y-4">
                      <h4 className="text-xs font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                        <span>2. ตั้งค่าปรับจ่ายล่าช้า</span>
                      </h4>

                      {/* Mode Selector: คงที่ vs คูณไปเรื่อยๆ (2 รอบ) */}
                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-slate-300">
                          รูปแบบการคิดค่าปรับ
                        </label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setEditLateFeeMode("flat")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${
                              editLateFeeMode === "flat"
                                ? "bg-rose-500/15 border-rose-500/50 text-rose-200 shadow-sm"
                                : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                            }`}
                          >
                            <div className="text-xs font-bold flex items-center justify-between">
                              <span>ปรับคงที่ (แบบเดิม)</span>
                              {editLateFeeMode === "flat" && <Check className="w-3.5 h-3.5 text-rose-400" />}
                            </div>
                            <p className="text-[10px] text-slate-400 mt-0.5">
                              ปรับเท่าเดิมทุกรอบที่ค้างจ่าย
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => setEditLateFeeMode("progressive")}
                            className={`text-left p-2.5 rounded-xl border transition cursor-pointer ${
                              editLateFeeMode === "progressive"
                                ? "bg-amber-500/15 border-amber-500/50 text-amber-200 shadow-sm"
                                : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                            }`}
                          >
                            <div className="text-xs font-bold flex items-center justify-between">
                              <span>ปรับคูณไปเรื่อยๆ (เลือกได้ 2 รอบ)</span>
                              {editLateFeeMode === "progressive" && <Check className="w-3.5 h-3.5 text-amber-400" />}
                            </div>
                            <p className="text-[10px] text-slate-400 mt-0.5">
                              กำหนดรอบแรก (อาทิตย์/วัน) และรอบคูณเพิ่ม (อาทิตย์/วัน) แยกกันได้
                            </p>
                          </button>
                        </div>
                      </div>

                      {editLateFeeMode === "progressive" ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-slate-900/60 border border-amber-500/20 rounded-xl">
                          {/* รอบที่ 1: รอบแรกจะปรับเป็นอาทิตย์หรือวัน */}
                          <div className="space-y-1.5">
                            <label className="block text-xs font-semibold text-slate-200">
                              1. รอบแรกจะปรับเป็น
                            </label>
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditLateFeeUnit("week")}
                                className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                                  editLateFeeUnit === "week"
                                    ? "bg-amber-500/20 border-amber-400/70 text-amber-200 shadow-sm"
                                    : "bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                }`}
                              >
                                รายสัปดาห์ (อาทิตย์)
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditLateFeeUnit("day")}
                                className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                                  editLateFeeUnit === "day"
                                    ? "bg-amber-500/20 border-amber-400/70 text-amber-200 shadow-sm"
                                    : "bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                }`}
                              >
                                รายวัน (วัน)
                              </button>
                            </div>
                          </div>

                          {/* รอบที่ 2: คูณไปเรื่อยๆ จะเป็นวันหรืออาทิตย์ */}
                          <div className="space-y-1.5">
                            <label className="block text-xs font-semibold text-amber-300">
                              2. คูณไปเรื่อยๆ จะเป็น
                            </label>
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditLateFeeIncrementUnit("day")}
                                className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                                  editLateFeeIncrementUnit === "day"
                                    ? "bg-rose-500/20 border-rose-400/70 text-rose-200 shadow-sm"
                                    : "bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                }`}
                              >
                                คูณเป็นรายวัน (วัน)
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditLateFeeIncrementUnit("week")}
                                className={`py-2 px-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                                  editLateFeeIncrementUnit === "week"
                                    ? "bg-rose-500/20 border-rose-400/70 text-rose-200 shadow-sm"
                                    : "bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                }`}
                              >
                                คูณเป็นรายสัปดาห์ (อาทิตย์)
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        /* Unit Selector for flat mode: รายสัปดาห์ vs รายวัน */
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-slate-300">
                            ระยะเวลาคิดค่าปรับ
                          </label>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => setEditLateFeeUnit("week")}
                              className={`py-2 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                                editLateFeeUnit === "week"
                                  ? "bg-slate-800 border-amber-400/60 text-amber-300 shadow-sm"
                                  : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                              }`}
                            >
                              <span>รายสัปดาห์ (สัปดาห์ละ 1 ครั้ง)</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditLateFeeUnit("day")}
                              className={`py-2 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                                editLateFeeUnit === "day"
                                  ? "bg-slate-800 border-amber-400/60 text-amber-300 shadow-sm"
                                  : "bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                              }`}
                            >
                              <span>รายวัน (ปรับตามวันทุกวัน)</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Single Round-1 Start Weekday Selector */}
                      {(() => {
                        const selectedStartDay = editLateFeeDays[0] ?? 1;
                        const dayFullName = THAI_WEEKDAY_LABELS[selectedStartDay]?.full || "วันจันทร์";

                        let helperDesc = "";
                        if (editLateFeeMode === "progressive") {
                          if (editLateFeeUnit === "week" && editLateFeeIncrementUnit === "week") {
                            helperDesc = `รอบแรกเริ่มปรับใน${dayFullName} และรอบคูณเพิ่มสัปดาห์ถัดไปจะปรับทุก${dayFullName}`;
                          } else if (editLateFeeUnit === "week" && editLateFeeIncrementUnit === "day") {
                            helperDesc = `รอบแรกปรับรายสัปดาห์ใน${dayFullName} จากนั้นสัปดาห์ถัดไปจะเริ่มคูณเพิ่มรายวันตั้งแต่${dayFullName}เป็นต้นไปทุกวัน`;
                          } else if (editLateFeeUnit === "day" && editLateFeeIncrementUnit === "day") {
                            helperDesc = `รอบแรกเริ่มปรับใน${dayFullName} และคูณเพิ่มเป็นรายวันต่อเนื่องทุกวันจนกว่าจะโอนครบ`;
                          } else {
                            helperDesc = `รอบแรกปรับรายวันตั้งแต่${dayFullName} จากนั้นสัปดาห์ถัดไปจะคูณเพิ่มรายสัปดาห์ทุก${dayFullName}`;
                          }
                        } else if (editLateFeeUnit === "day") {
                          helperDesc = `รอบแรกเริ่มปรับใน${dayFullName} จากนั้นจะปรับรายวันต่อเนื่องทุกวันจนกว่าจะโอนครบ`;
                        } else {
                          helperDesc = `คิดค่าปรับประจำสัปดาห์ทุก${dayFullName} เวลา 00:00 น. (หากโอนครบก่อนถึง${dayFullName}จะไม่ถูกปรับ)`;
                        }

                        return (
                          <div className="bg-slate-900/60 border border-slate-800/90 rounded-xl p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-amber-400" />
                                <span>เลือกวันเริ่มปรับรอบแรก (ปรับวันไหน)</span>
                              </label>
                              <span className="text-[10px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-lg">
                                เริ่มรอบแรก: {dayFullName}
                              </span>
                            </div>

                            <div className="grid grid-cols-7 gap-1.5">
                              {ALL_WEEKDAYS.map((dayNum) => {
                                const isSelected = selectedStartDay === dayNum;
                                return (
                                  <button
                                    key={dayNum}
                                    type="button"
                                    onClick={() => setEditLateFeeDays([dayNum])}
                                    className={`py-2 rounded-xl border text-xs font-bold transition cursor-pointer flex flex-col items-center justify-center ${
                                      isSelected
                                        ? "bg-rose-500/20 border-rose-400/70 text-rose-200 shadow-sm"
                                        : "bg-slate-950/70 border-slate-800 text-slate-500 hover:border-slate-700 hover:text-slate-300"
                                    }`}
                                    title={THAI_WEEKDAY_LABELS[dayNum]?.full}
                                  >
                                    <span>{THAI_WEEKDAY_LABELS[dayNum]?.short}</span>
                                  </button>
                                );
                              })}
                            </div>

                            <p className="text-[10px] text-slate-400 leading-relaxed">
                              {helperDesc}
                            </p>
                          </div>
                        );
                      })()}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            {editLateFeeMode === "progressive"
                              ? `⚡ รอบแรกปรับ${editLateFeeUnit === "day" ? "รายวัน" : "รายสัปดาห์"} (บาท)`
                              : `⚡ ค่าปรับล่าช้า (บาท / ${editLateFeeUnit === "day" ? "วัน" : "สัปดาห์"})`}
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={editLateFeePerWeek}
                            onChange={(e) => setEditLateFeePerWeek(Math.max(0, Number(e.target.value) || 0))}
                            placeholder="เช่น 20, 50 (0 = ไม่มีค่าปรับ)"
                            className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-rose-400 text-rose-400 font-bold transition shadow-inner"
                          />
                        </div>

                        {editLateFeeMode === "progressive" ? (
                          <div>
                            <label className="block text-xs font-semibold text-amber-300 mb-1">
                              📈 คูณเพิ่มจากรอบเก่า (บาท/{editLateFeeIncrementUnit === "day" ? "วัน" : "สัปดาห์"})
                            </label>
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={editLateFeeIncrement}
                              onChange={(e) => setEditLateFeeIncrement(Math.max(0, Number(e.target.value) || 0))}
                              placeholder="เช่น 10, 20"
                              className="w-full px-3.5 py-2 bg-slate-900 border border-amber-500/40 rounded-xl text-xs font-mono focus:outline-none focus:border-amber-400 text-amber-300 font-bold transition shadow-inner"
                            />
                          </div>
                        ) : (
                          <div>
                            <label className="block text-xs font-semibold text-slate-300 mb-1">
                              เงื่อนไข / หมายเหตุค่าปรับ
                            </label>
                            <input
                              type="text"
                              value={editLateFeeNote}
                              onChange={(e) => setEditLateFeeNote(e.target.value)}
                              placeholder="เช่น ปรับถ้าจ่ายเกินวันอาทิตย์"
                              className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs focus:outline-none focus:border-rose-400 text-slate-200 transition shadow-inner"
                            />
                          </div>
                        )}
                      </div>

                      {editLateFeeMode === "progressive" && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            เงื่อนไข / หมายเหตุค่าปรับ
                          </label>
                          <input
                            type="text"
                            value={editLateFeeNote}
                            onChange={(e) => setEditLateFeeNote(e.target.value)}
                            placeholder="เช่น จ่ายครบเมื่อไหร่ค่าปรับรีเซ็ตกลับเป็นรอบแรก"
                            className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs focus:outline-none focus:border-rose-400 text-slate-200 transition shadow-inner"
                          />
                        </div>
                      )}

                      <div className="text-[11px] text-slate-300/90 leading-relaxed font-sans bg-slate-900/80 border border-slate-800 px-3.5 py-2.5 rounded-xl space-y-1.5">
                        <p className="flex items-center gap-1.5 font-semibold text-rose-300">
                          <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          <span>
                            กฎค่าปรับ: {formatLateFeeRuleText(editLateFeePerWeek, {
                              mode: editLateFeeMode,
                              increment: editLateFeeIncrement,
                              unit: editLateFeeUnit,
                              incrementUnit: editLateFeeMode === "progressive" ? editLateFeeIncrementUnit : editLateFeeUnit,
                              lateFeeDays: editLateFeeDays,
                            })}
                          </span>
                        </p>
                        {(editLateFeePerWeek || 0) > 0 && (
                          <p className="text-[10px] text-slate-400 font-mono tabular-nums">
                            {editLateFeeMode === "progressive"
                              ? editLateFeeUnit === editLateFeeIncrementUnit
                                ? `ตัวอย่างรอบค้าง: ${editLateFeeUnit === "day" ? "วันที่" : "อาทิตย์ที่"} 1 (+฿${editLateFeePerWeek}) → ${editLateFeeUnit === "day" ? "วันที่" : "อาทิตย์ที่"} 2 (+฿${roundBaht(editLateFeePerWeek + editLateFeeIncrement)}) → ${editLateFeeUnit === "day" ? "วันที่" : "อาทิตย์ที่"} 3 (+฿${roundBaht(editLateFeePerWeek + editLateFeeIncrement * 2)})`
                                : editLateFeeUnit === "week"
                                ? `ตัวอย่าง: รอบแรกทั้งสัปดาห์ (+฿${editLateFeePerWeek}) → หากยังค้าง รอบคูณรายวัน: วันที่ 1 (+฿${roundBaht(editLateFeePerWeek + editLateFeeIncrement)}) → วันที่ 2 (+฿${roundBaht(editLateFeePerWeek + editLateFeeIncrement * 2)})`
                                : `ตัวอย่าง: รอบแรกปรับรายวัน (วันละ +฿${editLateFeePerWeek}) → หากยังค้าง รอบคูณรายสัปดาห์: สัปดาห์ที่ 2 (+฿${roundBaht(editLateFeePerWeek + editLateFeeIncrement)}) → สัปดาห์ที่ 3 (+฿${roundBaht(editLateFeePerWeek + editLateFeeIncrement * 2)})`
                              : editLateFeeUnit === "day"
                              ? `ตัวอย่าง: เริ่มปรับ${THAI_WEEKDAY_LABELS[editLateFeeDays[0] ?? 1]?.full || "วันจันทร์"} ค้าง 1 วัน +฿${editLateFeePerWeek} • ค้าง 3 วัน +฿${roundBaht(editLateFeePerWeek * 3)} (หยุดคิดทันทีเมื่อโอนครบ)`
                              : `ตัดรอบคิดค่าปรับอัตโนมัติทุก${THAI_WEEKDAY_LABELS[editLateFeeDays[0] ?? 1]?.full || "วันจันทร์"} เวลา 00:00 น.`}
                          </p>
                        )}
                        <p className="text-[10px] text-emerald-300/90 pt-1 border-t border-slate-800/80">
                          🛡️ ระบบป้องกันการปรับย้อนหลัง: หากเปลี่ยนระบบค่าปรับกลางคัน ยอดเดิมและวัน/สัปดาห์ที่ผ่านไปแล้วจะไม่ถูกปรับย้อนหลัง และระบบค่าปรับใหม่จะเริ่มนับรอบที่ 1 ตั้งแต่รอบถัดไปเป็นต้นไป
                        </p>
                      </div>
                    </div>

                    {/* SECTION 3: Leader Management & Co-Leaders (Leader Only) */}
                    <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-4 space-y-4">
                      <h4 className="text-xs font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                        <Crown className="w-3.5 h-3.5 text-emerald-400" />
                        <span>3. จัดการแอดหัวหน้ากลุ่ม & ผู้ดูแลร่วม</span>
                      </h4>

                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">
                          👑 รายชื่อหัวหน้ากลุ่มร่วม (Co-Leaders)
                        </label>
                        <input
                          type="text"
                          value={editCoLeadersInput}
                          onChange={(e) => setEditCoLeadersInput(e.target.value)}
                          placeholder="เช่น อาร์ม, แจน, มิว (คั่นด้วยเครื่องหมายจุลภาค ,)"
                          className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs focus:outline-none focus:border-emerald-500 text-slate-100 transition shadow-inner"
                        />
                        <p className="text-[10px] text-slate-400 mt-1">
                          ระบุชื่อเล่นหรือชื่อสมาชิกที่จะแสดงป้ายหัวหน้ากลุ่มในหน้าตารางสมาชิก
                        </p>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">
                          🔑 รหัสแอดหัวหน้ากลุ่ม (Leader Access Passcode)
                        </label>
                        <input
                          type="text"
                          value={editLeaderPasscode}
                          onChange={(e) => setEditLeaderPasscode(e.target.value)}
                          placeholder="ตั้งรหัสลับสำหรับให้เครื่องอื่นแอดสิทธิ์หัวหน้ากลุ่ม"
                          className="w-full px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-amber-400 text-amber-300 transition shadow-inner"
                        />
                        <p className="text-[10px] text-slate-400 mt-1">
                          สมาชิกหรือแอดมินท่านอื่นสามารถนำรหัสนี้มากรอกที่ปุ่มฟันเฟือง เพื่อรับสิทธิ์หัวหน้ากลุ่มบนเครื่องของตนเอง
                        </p>
                      </div>
                    </div>

                    {/* SECTION: Discord Webhook & Discord Bot Integration */}
                    <div className="bg-slate-950/60 border border-indigo-500/30 rounded-2xl p-4 space-y-5">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
                          <Bot className="w-4 h-4 text-indigo-400" />
                          <span>4. ระบบบอทและแจ้งเตือน Discord (Discord Bot & Webhook)</span>
                        </h4>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 font-mono font-semibold border border-indigo-500/30">
                          คำสั่ง !เช็ค & !ยอดเงิน
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
                        เมื่อมีคนพิมพ์คำสั่ง <span className="font-mono text-indigo-300 font-bold bg-indigo-950/80 px-1.5 py-0.5 rounded border border-indigo-500/30">!เช็ค</span> บอทจะสรุปทันทีว่าใครยังไม่โอนและค้างยอดเท่าไหร่ และพิมพ์ <span className="font-mono text-emerald-300 font-bold bg-emerald-950/80 px-1.5 py-0.5 rounded border border-emerald-500/30">!ยอดเงิน</span> เพื่อดูยอดเงินกองกลางสะสม
                      </p>

                      {/* SUB-SECTION 1: Discord Bot Setup */}
                      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Terminal className="w-3.5 h-3.5 text-indigo-400" />
                            <span className="text-xs font-bold text-slate-200">Discord Bot (รับคำสั่งแชท !เช็ค / !ยอดเงิน)</span>
                          </div>
                          {discordBotStatus?.isConnected ? (
                            <span className="flex items-center gap-1.5 text-[10px] font-semibold text-emerald-400 bg-emerald-950/80 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                              <span>ออนไลน์ ({discordBotStatus.botUsername || "Bot"})</span>
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold text-slate-400 bg-slate-800/80 border border-slate-700 px-2 py-0.5 rounded-full">
                              ยังไม่ได้เชื่อมต่อบอท
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between py-1 border-y border-slate-800/60">
                          <span className="text-xs text-slate-300">เปิดใช้งาน Discord Bot ตอบรับคำสั่ง</span>
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editDiscordBotEnabled}
                              onChange={(e) => setEditDiscordBotEnabled(e.target.checked)}
                              className="sr-only peer"
                            />
                            <div className="w-9 h-5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600"></div>
                            <span className="ml-2 text-xs font-semibold text-slate-300">
                              {editDiscordBotEnabled ? "เปิด" : "ปิด"}
                            </span>
                          </label>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            Discord Bot Token
                          </label>
                          <input
                            type="password"
                            value={editDiscordBotToken}
                            onChange={(e) => setEditDiscordBotToken(e.target.value)}
                            placeholder="MTAyNz... (วาง Bot Token จาก Discord Developer Portal)"
                            className="w-full px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-indigo-500 text-indigo-200 transition shadow-inner"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            Discord Channel ID (ไม่บังคับ - ปล่อยว่างไว้เพื่อตอบทุกห้องที่เชิญบอทเข้า)
                          </label>
                          <input
                            type="text"
                            value={editDiscordChannelId}
                            onChange={(e) => setEditDiscordChannelId(e.target.value)}
                            placeholder="เช่น 123456789012345678 (คลิกขวาที่ห้องแชทแล้วเลือก Copy Channel ID)"
                            className="w-full px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-indigo-500 text-slate-300 transition shadow-inner"
                          />
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={discordBotConnecting || !editDiscordBotToken.trim()}
                            onClick={handleConnectDiscordBot}
                            className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition ${
                              discordBotConnecting || !editDiscordBotToken.trim()
                                ? "bg-slate-800/60 text-slate-600 border border-slate-800 cursor-not-allowed"
                                : "bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm cursor-pointer active:scale-98"
                            }`}
                          >
                            <Bot className="w-3.5 h-3.5" />
                            <span>{discordBotConnecting ? "กำลังเชื่อมต่อ..." : "เชื่อมต่อ Discord Bot"}</span>
                          </button>

                          {discordBotStatus?.isConnected && (
                            <button
                              type="button"
                              onClick={handleDisconnectDiscordBot}
                              className="py-2 px-3 rounded-xl text-xs font-semibold bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 transition cursor-pointer"
                            >
                              ตัดการเชื่อมต่อ
                            </button>
                          )}
                        </div>

                        {/* Bot Guide Card */}
                        <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-[11px] text-slate-400 space-y-1.5">
                          <p className="font-bold text-indigo-300 flex items-center gap-1.5">
                            <ExternalLink className="w-3 h-3" />
                            <span>วิธีสร้างและตั้งค่า Discord Bot ใน 3 ขั้นตอน:</span>
                          </p>
                          <ol className="list-decimal list-inside space-y-1 text-slate-300 leading-relaxed">
                            <li>ไปที่ <strong className="text-white">discord.com/developers/applications</strong> &gt; กด <strong>New Application</strong></li>
                            <li>ไปที่แท็บ <strong className="text-white">Bot</strong> &gt; เลื่อนลงมาเปิด <strong className="text-amber-300 underline">MESSAGE CONTENT INTENT</strong> (จำเป็นมากเพื่อให้บอทอ่านคำสั่งได้) &gt; กด <strong>Reset Token</strong> แล้วคัดลอกมาใส่ช่องข้างบน</li>
                            <li>ไปที่แท็บ <strong className="text-white">OAuth2</strong> &gt; URL Generator &gt; ติ๊ก <strong className="text-white">bot</strong> &gt; ติ๊กสิทธิ์ <em>Send Messages, Embed Links, Read Message History</em> แล้วเปิดลิงก์เพื่อเชิญบอทเข้าเซิร์ฟเวอร์ Discord</li>
                          </ol>
                          <div className="pt-1.5 border-t border-slate-800 text-[10px] text-indigo-200/90 flex flex-wrap gap-x-3 gap-y-1">
                            <span>💬 <strong className="text-rose-300 font-mono">!เช็ค</strong>: ยอดค้างปัจจุบัน</span>
                            <span>💬 <strong className="text-amber-300 font-mono">!เช็คก่อน</strong>: ยอดค้างอาทิตย์ก่อน</span>
                            <span>💬 <strong className="text-indigo-300 font-mono">!ยอดเงิน</strong>: ยอดเงินกองกลาง</span>
                            <span>💬 <strong className="text-slate-300 font-mono">!คำสั่ง</strong>: ดูคำสั่งทั้งหมด</span>
                          </div>
                        </div>
                      </div>

                      {/* SUB-SECTION 2: Discord Webhook Integration */}
                      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Radio className="w-3.5 h-3.5 text-indigo-400 animate-pulse" />
                            <span className="text-xs font-bold text-slate-200">Discord Webhook (แจ้งเตือนสลิป & ยอดเงินเข้า)</span>
                          </div>
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editDiscordWebhookEnabled}
                              onChange={(e) => setEditDiscordWebhookEnabled(e.target.checked)}
                              className="sr-only peer"
                            />
                            <div className="w-9 h-5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600"></div>
                            <span className="ml-2 text-xs font-semibold text-slate-300">
                              {editDiscordWebhookEnabled ? "เปิด" : "ปิด"}
                            </span>
                          </label>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            Discord Webhook URL
                          </label>
                          <input
                            type="url"
                            value={editDiscordWebhookUrl}
                            onChange={(e) => {
                              setEditDiscordWebhookUrl(e.target.value);
                              setDiscordTestResult(null);
                            }}
                            placeholder="https://discord.com/api/webhooks/..."
                            className="w-full px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-indigo-500 text-indigo-200 transition shadow-inner"
                          />
                          <p className="text-[10px] text-slate-500 mt-1">
                            วิธีสร้าง: ใน Discord &gt; Edit Channel &gt; Integrations &gt; Webhooks &gt; New Webhook &gt; Copy Webhook URL
                          </p>
                        </div>

                        <div className="space-y-1.5 pt-1">
                          <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300">
                            <input
                              type="checkbox"
                              checked={editDiscordNotifyOnSlip}
                              onChange={(e) => setEditDiscordNotifyOnSlip(e.target.checked)}
                              className="rounded border-slate-700 text-indigo-500 focus:ring-indigo-500 bg-slate-800"
                            />
                            <span>แจ้งเตือนเมื่อสมาชิกสแกนสลิปผ่าน AI สำเร็จ</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300">
                            <input
                              type="checkbox"
                              checked={editDiscordNotifyOnManualTx}
                              onChange={(e) => setEditDiscordNotifyOnManualTx(e.target.checked)}
                              className="rounded border-slate-700 text-indigo-500 focus:ring-indigo-500 bg-slate-800"
                            />
                            <span>แจ้งเตือนเมื่อหัวหน้ากลุ่มบันทึกยอดเงินแบบกรอกมือ</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-300 bg-indigo-950/30 border border-indigo-500/20 p-2 rounded-xl">
                            <input
                              type="checkbox"
                              checked={editDiscordSendSlipImage}
                              onChange={(e) => setEditDiscordSendSlipImage(e.target.checked)}
                              className="rounded border-slate-700 text-indigo-500 focus:ring-indigo-500 bg-slate-800"
                            />
                            <span className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-indigo-200">📷 แนบรูปภาพสลิปส่งไปด้วยใน Discord</span>
                              <span className="text-[10px] text-emerald-400 font-semibold bg-emerald-950/60 border border-emerald-500/30 px-1.5 py-0.5 rounded">
                                แสดงรูปในแชททันที
                              </span>
                            </span>
                          </label>
                        </div>

                        <button
                          type="button"
                          disabled={discordTesting || !editDiscordWebhookUrl.trim()}
                          onClick={handleTestDiscordWebhook}
                          className={`w-full py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition ${
                            discordTesting || !editDiscordWebhookUrl.trim()
                              ? "bg-slate-800/60 text-slate-600 border border-slate-800 cursor-not-allowed"
                              : "bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 hover:text-indigo-200 border border-indigo-500/40 cursor-pointer shadow-sm active:scale-98"
                          }`}
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{discordTesting ? "กำลังส่งข้อความทดสอบ..." : "🔔 ทดสอบส่งข้อความไปยัง Discord (Test Webhook)"}</span>
                        </button>
                      </div>

                      {/* SUB-SECTION 2.2: Discord Webhook 2 (แจ้งเตือนรายชื่อยอดค้าง & สรุปยอดหนี้) */}
                      <div className="bg-slate-900/80 border border-rose-500/20 rounded-xl p-3.5 space-y-3 relative overflow-hidden">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <BellRing className="w-4 h-4 text-rose-400 animate-pulse shrink-0" />
                            <div>
                              <span className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                                Webhook 2: แจ้งเตือนรายชื่อยอดค้าง
                                <span className="text-[10px] text-rose-300 font-normal bg-rose-950/60 border border-rose-500/30 px-1.5 py-0.5 rounded">
                                  รายชื่อยอดค้าง & ค่าปรับ
                                </span>
                              </span>
                            </div>
                          </div>
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editDiscordOverdueWebhookEnabled}
                              onChange={(e) => setEditDiscordOverdueWebhookEnabled(e.target.checked)}
                              className="sr-only peer"
                            />
                            <div className="w-9 h-5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-rose-600"></div>
                            <span className="ml-2 text-xs font-semibold text-slate-300">
                              {editDiscordOverdueWebhookEnabled ? "เปิด" : "ปิด"}
                            </span>
                          </label>
                        </div>

                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          ช่องทางส่งการ์ดสรุปรายชื่อคนที่ยังไม่โอนเงิน พร้อมยอดหนี้และค่าปรับโดยเฉพาะ เข้าห้อง Discord ที่ต้องการ (เช่น ห้อง #เตือนยอดค้าง หรือ #การเงิน)
                        </p>

                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            Discord Webhook URL (แจ้งเตือนยอดค้าง)
                          </label>
                          <input
                            type="url"
                            value={editDiscordOverdueWebhookUrl}
                            onChange={(e) => {
                              setEditDiscordOverdueWebhookUrl(e.target.value);
                              setDiscordOverdueTestResult(null);
                              setDiscordOverdueBroadcastResult(null);
                            }}
                            placeholder="https://discord.com/api/webhooks/..."
                            className="w-full px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono focus:outline-none focus:border-rose-500 text-rose-200 transition shadow-inner"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1 flex items-center justify-between">
                            <span>ข้อความแท็ก / Mention เวลาเตือนยอดค้าง (ไม่บังคับ)</span>
                            <span className="text-[10px] text-slate-500 font-mono">เช่น @everyone หรือ @here</span>
                          </label>
                          <input
                            type="text"
                            value={editDiscordOverdueMentionText}
                            onChange={(e) => setEditDiscordOverdueMentionText(e.target.value)}
                            placeholder="@everyone อย่าลืมโอนเงินเข้าก๊วนประจำสัปดาห์นี้นะครับ!"
                            className="w-full px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs focus:outline-none focus:border-rose-500 text-slate-200 transition shadow-inner"
                          />
                        </div>

                        {/* แจ้งเตือนยอดค้างทันทีเมื่อมีคนโอนเข้า */}
                        <div className="bg-slate-950/80 border border-emerald-500/25 rounded-xl p-3 flex items-center justify-between">
                          <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                              <Sparkles className="w-3.5 h-3.5" />
                            </div>
                            <div>
                              <span className="text-xs font-bold text-slate-100 block">
                                แจ้งเตือนยอดค้างทันทีเมื่อมีคนโอนเงินเข้า
                              </span>
                              <p className="text-[10px] text-slate-400">
                                เมื่อสมาชิกโอนเงินหรือสแกนสลิป จะส่งการ์ดสรุปยอดค้างคงเหลือล่าสุดเข้า Webhook นี้ด้วย
                              </p>
                            </div>
                          </div>
                          <label className="relative inline-flex items-center cursor-pointer ml-3 shrink-0">
                            <input
                              type="checkbox"
                              checked={editDiscordOverdueNotifyOnTransfer}
                              onChange={(e) => setEditDiscordOverdueNotifyOnTransfer(e.target.checked)}
                              className="sr-only peer"
                            />
                            <div className="w-8 h-4 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[1px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-3.5 after:w-3.5 after:transition-all peer-checked:bg-emerald-500"></div>
                            <span className="ml-1.5 text-[11px] font-semibold text-slate-300">
                              {editDiscordOverdueNotifyOnTransfer ? "เปิด" : "ปิด"}
                            </span>
                          </label>
                        </div>

                        {/* Automated Schedule Info & Status: 06:00, 09:00, 11:30, 12:00, 15:00, 20:00 */}
                        {/* Automated Schedule Info & Status: Customizable Hourly Slots (00:00 - 23:00) */}
                        <div className="bg-slate-950/80 border border-amber-500/25 rounded-xl p-3.5 space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1.5">
                              <Clock className="w-4 h-4 text-amber-400" />
                              <div>
                                <span className="text-xs font-bold text-slate-100">
                                  แจ้งเตือนอัตโนมัติตามชั่วโมงที่เลือก ({editDiscordOverdueScheduleSlots.length} รอบ/วัน)
                                </span>
                                <p className="text-[10px] text-slate-400">
                                  เลือกชั่วโมงที่ต้องการให้ระบบส่งแจ้งเตือนยอดค้างเข้า Discord Webhook อัตโนมัติ
                                </p>
                              </div>
                            </div>
                            <label className="relative inline-flex items-center cursor-pointer ml-2 shrink-0">
                              <input
                                type="checkbox"
                                checked={editDiscordOverdueAutoSchedule}
                                onChange={(e) => setEditDiscordOverdueAutoSchedule(e.target.checked)}
                                className="sr-only peer"
                              />
                              <div className="w-8 h-4 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[1px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-3.5 after:w-3.5 after:transition-all peer-checked:bg-amber-500"></div>
                              <span className="ml-1.5 text-[11px] font-semibold text-slate-300">
                                {editDiscordOverdueAutoSchedule ? "เปิดส่งอัตโนมัติ" : "ปิด"}
                              </span>
                            </label>
                          </div>

                          {/* Quick Selection Presets */}
                          <div className="space-y-1.5 pt-1">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-semibold text-slate-300 flex items-center gap-1">
                                <span>⏰ เลือกเวลาส่งรายชั่วโมง (คลิกเพื่อเปิด/ปิด):</span>
                              </span>
                              <span className="text-[10px] font-medium text-amber-400">
                                {editDiscordOverdueScheduleSlots.length === 0
                                  ? "ยังไม่ได้เลือกเวลา"
                                  : `เลือกแล้ว ${editDiscordOverdueScheduleSlots.length} เวลา`}
                              </span>
                            </div>

                            {/* Preset Buttons */}
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setEditDiscordOverdueScheduleSlots([...ALL_HOURLY_SLOTS])}
                                className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
                              >
                                ทั้งหมด 24 ชม.
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditDiscordOverdueScheduleSlots([
                                    "08:00",
                                    "09:00",
                                    "10:00",
                                    "11:00",
                                    "12:00",
                                    "13:00",
                                    "14:00",
                                    "15:00",
                                    "16:00",
                                    "17:00",
                                    "18:00",
                                    "19:00",
                                    "20:00",
                                  ])
                                }
                                className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
                              >
                                กลางวัน (08:00-20:00)
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditDiscordOverdueScheduleSlots([
                                    "09:00",
                                    "10:00",
                                    "11:00",
                                    "12:00",
                                    "13:00",
                                    "14:00",
                                    "15:00",
                                    "16:00",
                                    "17:00",
                                    "18:00",
                                  ])
                                }
                                className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition cursor-pointer"
                              >
                                เวลางาน (09:00-18:00)
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditDiscordOverdueScheduleSlots([...DEFAULT_SCHEDULED_SLOTS])}
                                className="px-2 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 transition cursor-pointer"
                              >
                                มาตรฐาน (6 รอบ)
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditDiscordOverdueScheduleSlots([])}
                                className="px-2 py-0.5 rounded text-[10px] font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 transition cursor-pointer"
                              >
                                ล้างทั้งหมด
                              </button>
                            </div>

                            {/* 24-Hour Interactive Grid */}
                            <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 gap-1 pt-1.5 max-h-56 overflow-y-auto pr-0.5">
                              {ALL_HOURLY_SLOTS.map((time) => {
                                const isSelected = editDiscordOverdueScheduleSlots.includes(time);
                                const isSentToday =
                                  activeGroup?.discordSentSlotsToday?.some((k) => k.endsWith(`_${time}`)) ||
                                  activeGroup?.lastAutoOverdueSlotKey?.endsWith(`_${time}`) ||
                                  activeGroup?.discordLastAutoOverdueSlot === time;

                                return (
                                  <button
                                    key={time}
                                    type="button"
                                    onClick={() => {
                                      setEditDiscordOverdueScheduleSlots((prev) =>
                                        prev.includes(time)
                                          ? prev.filter((s) => s !== time)
                                          : [...prev, time].sort()
                                      );
                                    }}
                                    className={`p-1.5 rounded-lg border text-xs flex flex-col items-center justify-center gap-0.5 transition cursor-pointer select-none ${
                                      isSelected
                                        ? "bg-amber-500/20 border-amber-500/60 text-amber-200 shadow-sm ring-1 ring-amber-500/30"
                                        : "bg-slate-900/50 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                                    }`}
                                  >
                                    <div className="flex items-center gap-1">
                                      <span className="font-mono font-bold text-[11px]">{time}</span>
                                    </div>
                                    {isSentToday ? (
                                      <span className="text-[9px] font-semibold px-1 rounded bg-emerald-500/20 text-emerald-300 flex items-center gap-0.5">
                                        <Check className="w-2 h-2" /> ส่งแล้ว
                                      </span>
                                    ) : (
                                      <span
                                        className={`text-[9px] font-medium ${
                                          isSelected ? "text-amber-400/90" : "text-slate-500"
                                        }`}
                                      >
                                        {isSelected ? "เลือกไว้" : "ปิด"}
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>

                            {/* Selected summary */}
                            <div className="text-[11px] text-slate-400 bg-slate-900/70 p-2 rounded-lg border border-slate-800 flex flex-wrap items-center justify-between gap-1">
                              <span>
                                📌 รอบเวลาที่เลือก:{" "}
                                {editDiscordOverdueScheduleSlots.length > 0 ? (
                                  <strong className="text-amber-300 font-mono">
                                    {editDiscordOverdueScheduleSlots.join(", ")} น.
                                  </strong>
                                ) : (
                                  <span className="text-rose-400 font-semibold">
                                    (ไม่ได้เลือกเวลา ระบบจะไม่ส่งอัตโนมัติ)
                                  </span>
                                )}
                              </span>
                            </div>
                          </div>

                          {/* Quick Trigger Check Button & Cron URL */}
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={cronChecking || !editDiscordOverdueWebhookUrl.trim()}
                              onClick={handleTriggerSchedulerCheckNow}
                              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                                cronChecking || !editDiscordOverdueWebhookUrl.trim()
                                  ? "bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700"
                                  : "bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 cursor-pointer shadow-sm active:scale-98"
                              }`}
                              title="ส่งการ์ดยอดค้างเข้า Discord ทันทีตอนนี้เพื่อทดสอบ"
                            >
                              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                              <span>{cronChecking ? "กำลังส่งเข้า Discord..." : "⚡ ทดสอบยิงยอดค้างเข้า Discord ทันที"}</span>
                            </button>

                            <button
                              type="button"
                              disabled={cronChecking}
                              onClick={handleResetTodaySlots}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/30 hover:border-amber-500/50 cursor-pointer transition active:scale-98"
                              title="ล้างประวัติการส่งของวันนี้ เพื่อให้ระบบเริ่มส่งรอบเวลาของวันนี้ใหม่อีกครั้ง"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                              <span>🔄 รีเซ็ตคิวส่งวันนี้</span>
                            </button>

                            <button
                              type="button"
                              onClick={handleCopyCronUrl}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 cursor-pointer transition active:scale-98"
                              title="คัดลอกลิงก์ Cron URL ไปใส่ใน cron-job.org หรือ UptimeRobot เพื่อให้ส่งอัตโนมัติ 24 ชม. แม้ไม่มีใครเปิดเว็บ"
                            >
                              <Copy className="w-3.5 h-3.5 text-slate-400" />
                              <span>{cronCopied ? "✓ คัดลอกแล้ว!" : "📋 คัดลอก Cron URL (24 ชม.)"}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setShowCronGuideModal(true)}
                              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/40 cursor-pointer transition active:scale-98"
                              title="ดูวิธีตั้งค่าให้ระบบส่งอัตโนมัติตลอด 24 ชม. ฟรี แม้ไม่มีคนเปิดเว็บ"
                            >
                              <Zap className="w-3.5 h-3.5 text-indigo-400" />
                              <span>🌐 วิธีเปิดส่งตลอด 24 ชม. (ฟรี)</span>
                            </button>

                            {cronCheckResult && (
                              <span className="text-[11px] text-emerald-400 font-medium animate-pulse w-full pt-1">
                                {cronCheckResult}
                              </span>
                            )}
                          </div>

                          <div className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800 text-[10px] text-slate-400 space-y-1">
                            <p className="font-semibold text-slate-300">💡 การันตีส่งตรงตามรอบเวลาที่เลือก ไม่หลุดรอบ:</p>
                            <ul className="list-disc list-inside space-y-0.5 text-slate-400">
                              <li>
                                <strong className="text-slate-300">ขณะเปิดหน้าเว็บนี้ไว้:</strong> ระบบมี Heartbeat ตรวจสอบและยิงส่งเข้า Discord อัตโนมัติทุกชั่วโมงที่เลือกไว้
                              </li>
                              <li>
                                <strong className="text-slate-300">ขณะปิดหน้าเว็บ / ทำงาน 24 ชม.:</strong> แนะนำนำ <span className="text-amber-300">Cron Ping URL</span> ไปตั้งในเว็บฟรี เช่น <span className="text-amber-300 font-mono">cron-job.org</span> ให้ยิงกระตุ้นทุก 10-15 นาที เซิร์ฟเวอร์จะตื่นมาส่งตรงตามรอบเวลาที่คุณเลือกไว้แน่นอน 100%
                              </li>
                            </ul>
                          </div>
                        </div>

                        {/* Test & Broadcast buttons */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                          <button
                            type="button"
                            disabled={discordOverdueTesting || !editDiscordOverdueWebhookUrl.trim()}
                            onClick={handleTestDiscordOverdueWebhook}
                            className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                              discordOverdueTesting || !editDiscordOverdueWebhookUrl.trim()
                                ? "bg-slate-800/60 text-slate-600 border border-slate-800 cursor-not-allowed"
                                : "bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/40 cursor-pointer shadow-sm active:scale-98"
                            }`}
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{discordOverdueTesting ? "กำลังส่งทดสอบ..." : "🔔 ทดสอบ Webhook ยอดค้าง"}</span>
                          </button>

                          <button
                            type="button"
                            disabled={discordOverdueBroadcasting || !editDiscordOverdueWebhookUrl.trim()}
                            onClick={() => handleBroadcastOverdueList("current")}
                            className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                              discordOverdueBroadcasting || !editDiscordOverdueWebhookUrl.trim()
                                ? "bg-slate-800/60 text-slate-600 border border-slate-800 cursor-not-allowed"
                                : "bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white font-bold cursor-pointer shadow-md active:scale-98"
                            }`}
                          >
                            <BellRing className="w-3.5 h-3.5" />
                            <span>{discordOverdueBroadcasting ? "กำลังส่ง..." : "📢 ส่งแจ้งเตือนยอดค้างทันที"}</span>
                          </button>
                        </div>

                        {/* Results / Feedback */}
                        {discordOverdueTestResult && (
                          <div
                            className={`p-2.5 rounded-xl text-xs flex items-center gap-2 border ${
                              discordOverdueTestResult.success
                                ? "bg-emerald-950/40 border-emerald-500/30 text-emerald-300"
                                : "bg-rose-950/40 border-rose-500/30 text-rose-300"
                            }`}
                          >
                            {discordOverdueTestResult.success ? (
                              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                            )}
                            <span className="leading-snug">{discordOverdueTestResult.message}</span>
                          </div>
                        )}

                        {discordOverdueBroadcastResult && (
                          <div
                            className={`p-2.5 rounded-xl text-xs flex items-center gap-2 border ${
                              discordOverdueBroadcastResult.success
                                ? "bg-emerald-950/40 border-emerald-500/30 text-emerald-300"
                                : "bg-rose-950/40 border-rose-500/30 text-rose-300"
                            }`}
                          >
                            {discordOverdueBroadcastResult.success ? (
                              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                            )}
                            <span className="leading-snug">{discordOverdueBroadcastResult.message}</span>
                          </div>
                        )}
                      </div>

                      {/* SUB-SECTION 3: Interactive Command Simulator & Broadcast */}
                      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-3.5 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <MessageSquareCode className="w-3.5 h-3.5 text-indigo-400" />
                            <span className="text-xs font-bold text-slate-200">ทดสอบผลลัพธ์คำสั่ง Discord และส่งรายงาน</span>
                          </div>
                          <span className="text-[10px] text-slate-400">กดเพื่อดูตัวอย่างการ์ด</span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => handleRunDiscordCommand("!เช็ค")}
                            className={`py-2 px-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer border ${
                              commandPreviewCmd === "!เช็ค"
                                ? "bg-rose-500/20 border-rose-500/50 text-rose-300 shadow-sm"
                                : "bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-300"
                            }`}
                          >
                            <span className="font-mono font-bold text-rose-400">!เช็ค</span>
                            <span className="text-[11px]">(ยอดค้างปัจจุบัน)</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRunDiscordCommand("!เช็คก่อน")}
                            className={`py-2 px-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer border ${
                              commandPreviewCmd === "!เช็คก่อน"
                                ? "bg-amber-500/20 border-amber-500/50 text-amber-300 shadow-sm"
                                : "bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-300"
                            }`}
                          >
                            <span className="font-mono font-bold text-amber-400">!เช็คก่อน</span>
                            <span className="text-[11px]">(ยอดค้างอาทิตย์ก่อน)</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRunDiscordCommand("!ยอดเงิน")}
                            className={`py-2 px-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer border ${
                              commandPreviewCmd === "!ยอดเงิน"
                                ? "bg-indigo-500/20 border-indigo-500/50 text-indigo-300 shadow-sm"
                                : "bg-slate-950 hover:bg-slate-800 border-slate-800 text-slate-300"
                            }`}
                          >
                            <span className="font-mono font-bold text-indigo-400">!ยอดเงิน</span>
                            <span className="text-[11px]">(สรุปยอดกองกลาง)</span>
                          </button>
                        </div>

                        {/* Loading Indicator */}
                        {commandPreviewLoading && (
                          <div className="py-4 text-center text-xs text-indigo-300 flex items-center justify-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-indigo-400 animate-ping"></span>
                            <span>กำลังประมวลผลคำสั่ง Discord...</span>
                          </div>
                        )}

                        {/* Discord Card Preview */}
                        {commandPreviewData && !commandPreviewLoading && (
                          <div className="mt-2 space-y-3">
                            <div className="text-[10px] uppercase font-bold tracking-wider text-slate-400 flex items-center justify-between">
                              <span>ตัวอย่างข้อความที่บอทจะตอบกลับใน Discord:</span>
                              <span className="font-mono text-indigo-400">{commandPreviewCmd}</span>
                            </div>

                            {/* Realistic Discord Embed Mock */}
                            <div className="bg-[#2B2D31] border-l-4 rounded-r-lg p-3.5 text-xs font-sans text-slate-200 shadow-lg space-y-2.5"
                              style={{
                                borderLeftColor: commandPreviewData.color ? `#${commandPreviewData.color.toString(16).padStart(6, "0")}` : "#5865F2",
                              }}
                            >
                              <div className="font-bold text-white text-sm">
                                {commandPreviewData.title}
                              </div>

                              {commandPreviewData.description && (
                                <div className="text-slate-300 text-[11px] whitespace-pre-line leading-relaxed">
                                  {commandPreviewData.description}
                                </div>
                              )}

                              <div className="flex flex-wrap gap-2 pt-1">
                                {commandPreviewData.fields?.map((f: any, i: number) => (
                                  <div
                                    key={i}
                                    className={`bg-[#1E1F22]/70 rounded p-2 border border-white/5 space-y-1 ${
                                      f.inline ? "flex-1 min-w-[130px]" : "w-full"
                                    }`}
                                  >
                                    <div className="font-bold text-slate-300 text-[11px]">{f.name}</div>
                                    <div className="text-slate-200 text-[11px] whitespace-pre-line leading-relaxed font-mono">
                                      {f.value}
                                    </div>
                                  </div>
                                ))}
                              </div>

                              {commandPreviewData.footer && (
                                <div className="text-[10px] text-slate-400 pt-1 border-t border-white/10 flex items-center justify-between">
                                  <span>{commandPreviewData.footer.text}</span>
                                  <span>วันนี้ {new Date().toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}</span>
                                </div>
                              )}
                            </div>

                            {/* Broadcast / Send to Webhook button */}
                            {editDiscordWebhookUrl.trim() && (
                              <button
                                type="button"
                                onClick={() => handleRunDiscordCommand(commandPreviewCmd || "!เช็ค", true)}
                                className="w-full py-2 px-3 rounded-xl text-xs font-semibold bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 hover:text-emerald-200 border border-emerald-500/40 transition flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-98"
                              >
                                <Send className="w-3.5 h-3.5" />
                                <span>🚀 ส่งการ์ด {commandPreviewCmd} นี้เข้าห้อง Discord ทันที (Broadcast)</span>
                              </button>
                            )}

                            {commandSendSuccess && (
                              <div className="p-2.5 rounded-xl text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center gap-2">
                                <span>✓</span>
                                <span>{commandSendSuccess}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Toast / Result Message */}
                      {discordTestResult && (
                        <div
                          className={`p-2.5 rounded-xl text-xs font-sans flex items-start gap-2 ${
                            discordTestResult.success
                              ? "bg-emerald-500/10 border border-emerald-500/30 text-emerald-400"
                              : "bg-rose-500/10 border border-rose-500/30 text-rose-400"
                          }`}
                        >
                          <span className="shrink-0">{discordTestResult.success ? "✓" : "⚠️"}</span>
                          <span className="leading-tight">{discordTestResult.message}</span>
                        </div>
                      )}
                    </div>

                    {/* SECTION 5: Member Management & Safe Deletion (Leader Only) */}
                    <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-4 space-y-4">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5 text-rose-400" />
                          <span>4. จัดการและลบรายชื่อสมาชิกในก๊วน ({activeMembers.length} คน)</span>
                        </h4>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
                        คุณสามารถลบรายชื่อสมาชิกที่ไม่ต้องการได้ที่นี่ (ย้ายปุ่มลบมาไว้ในเมนูตั้งค่านี้เพื่อป้องกันการเผลอกดลบจากหน้าหลัก)
                      </p>

                      {activeMembers.length === 0 ? (
                        <p className="text-xs text-slate-500 italic text-center py-3">ยังไม่มีรายชื่อสมาชิกในกลุ่มนี้</p>
                      ) : (
                        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                          {activeMembers.map((m) => {
                            const memberTxsCount = transactions.filter((t) => t.memberId === m.id && t.groupId === activeGroupId).length;
                            return (
                              <div
                                key={m.id}
                                className="flex items-center justify-between p-2.5 bg-slate-900/80 border border-slate-800 rounded-xl hover:border-slate-700 transition"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-7 h-7 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center font-bold text-xs text-slate-300 shrink-0">
                                    {m.nickname.charAt(0).toUpperCase()}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <p className="text-xs font-bold text-slate-200 truncate">{m.nickname}</p>
                                      {m.customLateFee === 0 ? (
                                        <span className="text-[9px] font-sans font-bold text-teal-400 bg-teal-500/10 border border-teal-500/25 px-1.5 py-0.2 rounded shrink-0">
                                          🛡️ ปลอดค่าปรับ
                                        </span>
                                      ) : m.customLateFee !== undefined && m.customLateFee > 0 ? (
                                        <span className="text-[9px] font-sans font-bold text-rose-300 bg-rose-500/10 border border-rose-500/25 px-1.5 py-0.2 rounded shrink-0">
                                          ⚡ ปรับ ฿{m.customLateFee}/{activeGroup?.lateFeeUnit === "day" ? "วัน" : "สัปดาห์"}
                                        </span>
                                      ) : null}
                                      {m.discordUserId && (
                                        <span className="text-[9px] font-sans font-semibold text-indigo-300 bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 rounded shrink-0 flex items-center gap-1" title={`ผูก Discord ID: ${m.discordUserId}`}>
                                          <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                                          <span>@{m.discordUsername || "Discord"}</span>
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[10px] text-slate-400 truncate">
                                      {m.name} {memberTxsCount > 0 ? `• สลิป ${memberTxsCount} รายการ` : "• ยังไม่มีสลิป"}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteMember(m.id)}
                                    className="px-2.5 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 hover:text-rose-300 border border-rose-500/20 hover:border-rose-500/40 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer shrink-0"
                                    title={`ลบรายชื่อ ${m.nickname}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>ลบรายชื่อ</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* SECTION 5: Reset All Slips & Money (Keep Group & Members) */}
                    <div className="bg-rose-950/20 border border-rose-500/30 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                          <RotateCcw className="w-3.5 h-3.5 text-rose-400" />
                          <span>5. ล้างประวัติสลิป & ยอดเงินทั้งหมด (คงสมาชิกและก๊วนไว้)</span>
                        </h4>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed font-sans">
                        ลบประวัติสลิปการโอนเงินทั้งหมดในก๊วนนี้ ({transactions.filter((t) => t.groupId === activeGroupId).length} รายการ) และรีเซ็ตยอดเงินสะสมของสมาชิกทุกคนกลับเป็น 0 บาท <span className="text-amber-300 font-semibold">(โดยที่ก๊วน, รหัสผ่านเดิม, และรายชื่อสมาชิกทุกคนยังคงอยู่ตามปกติ)</span>
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowResetDataModal(true)}
                        className="w-full py-2.5 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 hover:border-rose-500/50 text-rose-300 hover:text-rose-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-[0.99]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>ล้างประวัติสลิปและรีเซ็ตยอดเงินในก๊วนนี้</span>
                      </button>
                    </div>

                    {/* SECTION 6: Restore Starter Group & History */}
                    <div className="bg-emerald-950/25 border border-emerald-500/30 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                          <span>6. คืนค่าระบบก่อนล้างข้อมูล / กู้คืนก๊วนเริ่มต้น</span>
                        </h4>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed font-sans">
                        คืนค่าก๊วนเดิม "ก๊วนเตะบอลวันเสาร์" พร้อมสมาชิกทั้ง 7 คน (ต้น, เอก, บอย, กอล์ฟ, นัท, ตั้ม, อาร์ม), ประวัติสลิปย้อนหลังครบทุกสัปดาห์, ยอดเงิน, และสิทธิ์แอดมินครบถ้วน
                      </p>
                      <button
                        type="button"
                        onClick={handleRestoreStarterData}
                        className="w-full py-2.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 hover:border-emerald-500/60 text-emerald-300 hover:text-emerald-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-[0.99]"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>🔄 คืนค่าระบบเดิม & กู้คืนก๊วนตัวอย่างพร้อมสมาชิก 7 คน</span>
                      </button>
                    </div>

                    {/* SECTION 7: Danger Zone - Delete Group Permanently */}
                    <div className="bg-rose-950/25 border border-rose-500/35 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                          <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                          <span>7. ลบก๊วนนี้อย่างถาวร (Danger Zone)</span>
                        </h4>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed font-sans">
                        ลบก๊วน <strong className="text-rose-400 font-semibold">"{activeGroup?.name}"</strong> พร้อมสมาชิกและประวัติการโอนทั้งหมดออกจากระบบอย่างถาวร (มีระบบยืนยันความปลอดภัยก่อนดำเนินการ)
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowMainDeleteConfirm(true)}
                        className="w-full py-2.5 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 hover:border-rose-500/60 text-rose-300 hover:text-rose-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer shadow-sm active:scale-[0.99]"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                        <span>🗑️ ลบก๊วนนี้ออกจากระบบอย่างถาวร</span>
                      </button>
                    </div>

                    {editGroupError && (
                      <p className="text-xs text-rose-400 font-sans">
                        ⚠️ {editGroupError}
                      </p>
                    )}

                    {editGroupSuccess && (
                      <p className="text-xs text-emerald-400 font-sans font-bold">
                        ✓ บันทึกการตั้งค่าก๊วนและระบบหัวหน้ากลุ่มเรียบร้อยแล้ว!
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-800">
                      <button
                        type="button"
                        onClick={() => setShowEditGroupModal(false)}
                        className="px-4 py-2 text-slate-400 hover:text-slate-200 transition text-xs font-medium cursor-pointer"
                      >
                        ยกเลิก
                      </button>
                      <button
                        type="submit"
                        className="px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl font-bold text-xs transition shadow-md shadow-amber-950/50 cursor-pointer flex items-center gap-1.5"
                      >
                        <Check className="w-4 h-4" />
                        <span>บันทึกการตั้งค่าทั้งหมด</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  /* FOR NON-LEADER MEMBERS: CLAIM LEADER ACCESS */
                  <div className="space-y-5">
                    <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center gap-2 text-amber-400">
                        <Crown className="w-5 h-5" />
                        <h4 className="text-sm font-bold">รับสิทธิ์หัวหน้ากลุ่ม (แอดหัวหน้าก๊วน)</h4>
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed">
                        หากคุณเป็นผู้สร้างกลุ่ม หรือได้รับรหัสหัวหน้ากลุ่มจากแอดมิน สามารถกรอกรหัสผ่านเพื่อรับสิทธิ์ดูแลก๊วนบนเครื่องของคุณได้ทันทีครับ
                      </p>

                      <form onSubmit={handleClaimLeader} className="space-y-3 pt-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-300 mb-1">
                            🔑 กรอกรหัสแอดหัวหน้ากลุ่ม (Leader Access Passcode)
                          </label>
                          <input
                            type="text"
                            value={claimLeaderPasscodeInput}
                            onChange={(e) => setClaimLeaderPasscodeInput(e.target.value)}
                            placeholder="กรอกรหัสผ่านหัวหน้ากลุ่ม หรือรหัสเข้ากลุ่ม"
                            className="w-full px-3.5 py-2.5 bg-slate-900 border border-slate-800 rounded-xl text-sm font-mono focus:outline-none focus:border-amber-400 text-amber-300 transition shadow-inner"
                          />
                        </div>

                        {claimLeaderError && (
                          <p className="text-xs text-rose-400">
                            ⚠️ {claimLeaderError}
                          </p>
                        )}

                        {claimLeaderSuccess && (
                          <p className="text-xs text-emerald-400 font-bold">
                            ✓ ยืนยันสิทธิ์หัวหน้ากลุ่มสำเร็จ! ตอนนี้คุณคือผู้ดูแลก๊วนนี้แล้ว
                          </p>
                        )}

                        <button
                          type="submit"
                          className="w-full py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl font-bold text-xs transition shadow-md shadow-amber-950/50 cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <Crown className="w-4 h-4" />
                          <span>ยืนยันรับสิทธิ์หัวหน้ากลุ่ม</span>
                        </button>
                      </form>
                    </div>

                    <div className="bg-slate-950/40 border border-slate-800/60 rounded-xl p-3.5 text-xs text-slate-400 space-y-1">
                      <p className="font-bold text-slate-300">💡 ข้อมูลการตั้งค่าปัจจุบันของกลุ่ม</p>
                      <p>• ยอดส่งเป้าหมาย: <span className="text-emerald-400 font-mono font-bold">฿{activeGroup?.targetAmountPerMember.toLocaleString("th-TH")}</span> / คน / สัปดาห์</p>
                      <p>• กฎค่าปรับ: <span className="text-rose-400 font-semibold">{formatLateFeeRuleText(activeGroup?.lateFeePerWeek || 0, getGroupLateFeeOptions(activeGroup))}</span></p>
                      {activeGroup?.coLeaders && activeGroup.coLeaders.length > 0 && (
                        <p>• หัวหน้าก๊วนร่วม: <span className="text-amber-400 font-bold">{activeGroup.coLeaders.join(", ")}</span></p>
                      )}
                    </div>

                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        onClick={() => setShowEditGroupModal(false)}
                        className="px-5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold transition cursor-pointer"
                      >
                        ปิดหน้าต่าง
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}

        {/* Modal: Guide for 24/7 background scheduler */}
        {showCronGuideModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-slate-900 border border-slate-700/80 rounded-2xl max-w-xl w-full p-5 max-h-[90vh] overflow-y-auto shadow-2xl text-slate-200 space-y-4"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2 text-amber-400">
                  <Clock className="w-5 h-5" />
                  <h3 className="font-bold text-base text-slate-100">
                    วิธีตั้งค่าให้ส่ง Discord ยอดค้าง 24 ชม. (แม้ไม่มีคนเปิดเว็บ)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCronGuideModal(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Explanation Card */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 space-y-2 text-xs text-slate-300">
                <div className="flex items-center gap-2 text-amber-300 font-bold">
                  <Sparkles className="w-4 h-4" />
                  <span>ทำไมเซิร์ฟเวอร์ถึงหลับเมื่อไม่มีคนเข้าเว็บ?</span>
                </div>
                <p className="text-slate-400 leading-relaxed">
                  บริการคลาวด์/Serverless จะพักการทำงาน (Sleep) เมื่อไม่มีคนเปิดหน้าเว็บเพื่อประหยัดทรัพยากร และจะตื่นทันทีเมื่อมีผู้ใช้งานเข้าเว็บหรือมีสัญญาณ Ping จากภายนอก
                </p>
                <p className="text-emerald-300 font-medium">
                  ✨ เพื่อให้ Discord ส่งยอดค้างอัตโนมัติตรงตามรอบเวลาที่คุณเลือกไว้ตลอด 24 ชม. แม้ไม่มีใครเปิดเว็บ สามารถตั้งค่าได้ฟรี 100% ตามวิธีด้านล่างครับ:
                </p>
              </div>

              {/* Method 1: Web-Cron (Best & Free) */}
              <div className="bg-slate-950/60 border border-indigo-500/30 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-indigo-300 font-bold text-sm">
                    <span className="w-5 h-5 rounded-full bg-indigo-500/20 text-indigo-300 text-xs flex items-center justify-center font-bold">1</span>
                    <span>วิธีที่ 1 (แนะนำที่สุด): ใช้บริการ Web-Cron ฟรี (ใช้เวลา 1 นาที)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-bold">
                    ฟรี 100%
                  </span>
                </div>

                <p className="text-xs text-slate-300">
                  นำ <strong>Cron Ping URL</strong> ด้านล่างนี้ ไปตั้งเวลาในเว็บตั้งเวลาฟรี เช่น <strong>cron-job.org</strong> หรือ <strong>uptimerobot.com</strong> ให้ยิงมาปลุกเซิร์ฟเวอร์ทุก 10-15 นาที:
                </p>

                {/* Copy Box */}
                <div className="bg-slate-900 border border-slate-700/80 rounded-lg p-2.5 flex items-center justify-between gap-2">
                  <div className="overflow-hidden">
                    <span className="text-[10px] text-slate-400 block font-semibold">Cron Ping URL:</span>
                    <p className="font-mono text-xs text-amber-300 truncate select-all">
                      {serverCronPingUrl || schedulerHeartbeat.getCronPingUrl()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyCronUrl}
                    className="shrink-0 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1 transition cursor-pointer shadow"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{cronCopied ? "คัดลอกแล้ว!" : "คัดลอก"}</span>
                  </button>
                </div>

                {/* Steps */}
                <div className="space-y-2 text-xs text-slate-300 pt-1">
                  <div className="flex items-start gap-2">
                    <span className="text-indigo-400 font-bold">สเต็ป 1:</span>
                    <span>
                      เข้าเว็บ <a href="https://cron-job.org" target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline font-bold inline-flex items-center gap-0.5">cron-job.org <ExternalLink className="w-3 h-3" /></a> หรือ <a href="https://uptimerobot.com" target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline font-bold inline-flex items-center gap-0.5">uptimerobot.com <ExternalLink className="w-3 h-3" /></a> (สมัครฟรี 30 วินาที)
                    </span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="text-indigo-400 font-bold">สเต็ป 2:</span>
                    <span>กด <strong>Create Cronjob</strong> นำ Cron Ping URL ด้านบนไปวางในช่อง URL</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="text-indigo-400 font-bold">สเต็ป 3:</span>
                    <span>ตั้งเวลาความถี่เป็น <strong>"Every 10 minutes"</strong> หรือ <strong>"Every 15 minutes"</strong> แล้วกด Save</span>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-emerald-950/30 border border-emerald-500/25 text-[11px] text-emerald-300">
                  ✓ เท่านี้ระบบภายนอกจะยิงปลุกเซิร์ฟเวอร์ให้ทุกวันตลอด 24 ชม. ส่งการ์ดยอดค้างเข้า Discord ครบทุกรอบเวลาตรงเป๊ะ แม้ไม่มีใครเปิดหน้าเว็บเลยครับ!
                </div>
              </div>

              {/* Method 2: GitHub Actions (Already built into project) */}
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 space-y-2 text-xs text-slate-300">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-bold text-slate-200 text-sm">
                    <span className="w-5 h-5 rounded-full bg-slate-800 text-slate-300 text-xs flex items-center justify-center font-bold">2</span>
                    <span>วิธีที่ 2: GitHub Actions (มีไฟล์ในระบบแล้ว)</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-400 font-semibold">
                    อัตโนมัติ
                  </span>
                </div>
                <p className="text-slate-400 leading-relaxed">
                  ในโปรเจกต์นี้มีไฟล์ <code className="text-amber-300 bg-slate-900 px-1 py-0.5 rounded">.github/workflows/overdue-scheduler.yml</code> สร้างไว้เรียบร้อยแล้ว หากคุณ Export หรือเชื่อมต่อโปรเจกต์กับ GitHub บอทของ GitHub จะรันให้ฟรีทุก 15 นาทีตลอด 24 ชม. โดยอัตโนมัติ
                </p>
              </div>

              {/* Method 3: Discord Bot Token */}
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 space-y-2 text-xs text-slate-300">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-bold text-slate-200 text-sm">
                    <span className="w-5 h-5 rounded-full bg-slate-800 text-slate-300 text-xs flex items-center justify-center font-bold">3</span>
                    <span>วิธีที่ 3: เปิดใช้งาน Discord Bot</span>
                  </div>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-400 font-semibold">
                    ออปชันเสริม
                  </span>
                </div>
                <p className="text-slate-400 leading-relaxed">
                  หากใส่ Bot Token ในเมนู <strong>"Discord Bot คำสั่งแชท"</strong> บอทจะเชื่อมต่อ WebSocket ค้างไว้กับ Discord ตลอดเวลา ทำให้เซิร์ฟเวอร์มีทราฟฟิกและตื่นอยู่ตลอด
                </p>
              </div>

              {/* Close Button */}
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setShowCronGuideModal(false)}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition cursor-pointer shadow"
                >
                  เข้าใจแล้ว ปิดหน้าต่าง
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Import AnimatePresence support wrapper */}
      <div className="hidden" />
    </div>
  );
}
