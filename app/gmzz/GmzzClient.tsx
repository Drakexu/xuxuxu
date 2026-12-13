"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Camera,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  GitMerge,
  History,
  ImagePlus,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Unlock,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

interface PersonProfile {
  id: string;
  name: string;
  aliases: string[];
  created_at: string;
  updated_at: string;
}

interface SessionEntry {
  person_id: string;
  name_at_time: string;
  source: "ocr" | "manual";
  vip?: boolean;
}

type NormBox = [number, number, number, number]; // [x, y, w, h] in 0..1

interface AttendanceShot {
  id: string;
  squad?: string;
  kind?: "roster" | "vip";
  captured_at: string;
  image_url: string;
  names: string[];
  boxes?: Record<string, NormBox>;
}

interface AuditLogItem {
  id: string;
  at: string;
  type: string;
  session_id?: string;
  session_title?: string;
  person_id?: string;
  person_name?: string;
  summary: string;
  note?: string;
}

interface AttendanceSession {
  id: string;
  title: string;
  tag: string;
  started_at: string;
  updated_at: string;
  members: string[];
  entries: SessionEntry[];
  shots: AttendanceShot[];
  note?: string;
  deleted_at?: string;
  deleted_note?: string;
}

interface AttendanceStore {
  schema_version: number;
  updated_at: string;
  people: PersonProfile[];
  sessions: AttendanceSession[];
  logs: AuditLogItem[];
  ocr_fixes?: Record<string, string>;
}

interface MemberStat {
  personId: string;
  name: string;
  aliases: string[];
  count: number;
  vipCount: number;
  score: number;
  missed: number;
  rate: number;
  lastDate: string;
  attendedSessionIds: Set<string>;
}

interface LightboxState {
  url: string;
  caption: string;
  highlightBox?: NormBox | null;
}

interface ReasonDialogState {
  title: string;
  description: string;
  placeholder: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: (reason: string) => Promise<void>;
}

type DatePreset = "all" | "week" | "month" | "custom";
type SortField = "score" | "count" | "vipCount" | "rate" | "lastDate" | "name";
type ViewMode = "members" | "sessions" | "logs" | "trash";

const ADMIN_STORAGE_KEY = "gmzz_admin_token_v1";
const ADMIN_REMEMBER_MS = 7 * 24 * 3600 * 1000; // 7 days

function formatDateTime(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatShortDate(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toDayStr(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toLocalDateTimeInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function findPersonBoxInShot(
  shot: AttendanceShot,
  person: PersonProfile,
  entry?: SessionEntry
): NormBox | null {
  const boxes = shot.boxes;
  if (!boxes) return null;
  const candidates = [entry?.name_at_time, person.name, ...(person.aliases || [])].filter(
    (v): v is string => Boolean(v && v.trim())
  );
  for (const nm of candidates) {
    if (boxes[nm]) return boxes[nm];
  }
  return null;
}

/**
 * Always compress uploaded screenshots in the browser before uploading to OSS:
 * - If autoCrop16x9 is enabled and image is 16:9 (>=1200w), crops ONLY the roster region [42,122,1878,868].
 * - Resizes to maxWidth=1280px (preserving exact aspect ratio).
 * - Encodes as WebP q=0.80 (~35-60 KB!), with automatic JPEG q=0.80 fallback for older Safari.
 */
async function prepareCompressedShotFile(file: File, autoCrop16x9: boolean, maxWidth = 1280): Promise<File> {
  return new Promise((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;

      const ratio = img.width / Math.max(1, img.height);
      if (autoCrop16x9 && ratio >= 1.65 && ratio <= 1.92 && img.width >= 1200) {
        sx = Math.round((42 / 1920) * img.width);
        sy = Math.round((122 / 1080) * img.height);
        sw = Math.round((1836 / 1920) * img.width);
        sh = Math.round((746 / 1080) * img.height);
      }

      const dw = sw > maxWidth ? maxWidth : sw;
      const dh = Math.max(1, Math.round((sh * dw) / Math.max(1, sw)));

      const canvas = document.createElement("canvas");
      canvas.width = dw;
      canvas.height = dh;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

      const baseName = file.name.replace(/\.[^.]+$/, "") || "shot";
      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob && webpBlob.type === "image/webp" && webpBlob.size > 0) {
            resolve(new File([webpBlob], `${baseName}.webp`, { type: "image/webp" }));
            return;
          }
          canvas.toBlob(
            (jpgBlob) => {
              if (jpgBlob && jpgBlob.size > 0) {
                resolve(new File([jpgBlob], `${baseName}.jpg`, { type: "image/jpeg" }));
              } else {
                resolve(file);
              }
            },
            "image/jpeg",
            0.8
          );
        },
        "image/webp",
        0.8
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(file);
    };
    img.src = objUrl;
  });
}

/**
 * Renders a roster screenshot tightly wrapped so percentage-based red highlight
 * coordinates map 1:1 to image pixels with zero drift and ZERO text obstructing adjacent cards.
 */
function AnnotatedShotImage({
  url,
  alt,
  box,
  compact = false,
  zoomed = false,
  onClick,
}: {
  url: string;
  alt: string;
  box?: NormBox | null;
  compact?: boolean;
  zoomed?: boolean;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`relative inline-block overflow-hidden rounded-lg border border-[#3a2f22] bg-[#0a090c] ${
        zoomed ? "w-[210vw] sm:w-[1550px] max-w-none" : "max-w-full"
      } ${onClick ? "cursor-zoom-in group hover:border-[#c8a258]/75 transition" : ""}`}
    >
      <img
        src={url}
        alt={alt}
        loading="lazy"
        className={`block ${
          zoomed ? "w-full h-auto" : compact ? "max-w-full h-auto max-h-56" : "max-w-full h-auto max-h-[76vh]"
        }`}
      />
      {box && (
        <div
          style={{
            left: `${(box[0] * 100).toFixed(3)}%`,
            top: `${(box[1] * 100).toFixed(3)}%`,
            width: `${(box[2] * 100).toFixed(3)}%`,
            height: `${(box[3] * 100).toFixed(3)}%`,
          }}
          className="pointer-events-none absolute rounded-[3px] border-[2.5px] border-[#ff3842] bg-[#ff3842]/10 shadow-[0_0_0_2px_rgba(255,56,66,0.28),0_0_16px_rgba(255,56,66,0.68)]"
        />
      )}
    </div>
  );
}

/** Subtle Victorian Tarot / Four-Pointed Star Emblem */
function LotmSigil() {
  return (
    <svg viewBox="0 0 36 36" className="w-7 h-7 sm:w-8 sm:h-8 shrink-0 text-[#dfba70]" fill="none" aria-hidden="true">
      <circle cx="18" cy="18" r="16" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1" />
      <circle cx="18" cy="18" r="12.5" stroke="currentColor" strokeOpacity="0.2" strokeWidth="0.8" strokeDasharray="2 2" />
      <path
        d="M18 4.5 L20.4 15.6 L31.5 18 L20.4 20.4 L18 31.5 L15.6 20.4 L4.5 18 L15.6 15.6 Z"
        fill="currentColor"
        fillOpacity="0.18"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <circle cx="18" cy="18" r="2.2" fill="#e04850" />
    </svg>
  );
}

export default function GmzzClient() {
  const [store, setStore] = useState<AttendanceStore | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");

  // Filters & view state
  const [view, setView] = useState<ViewMode>("members");
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [tagFilter, setTagFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("score");
  const [sortAsc, setSortAsc] = useState(false);

  // Interactive viewer state
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [lightboxZoomed, setLightboxZoomed] = useState(false);

  // Admin state + Mobile-friendly Login Modal
  const [adminPass, setAdminPass] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginInput, setLoginInput] = useState("");
  const [showLoginPass, setShowLoginPass] = useState(false);
  const [rememberLogin, setRememberLogin] = useState(true);
  const [loginErr, setLoginErr] = useState("");

  // In-page reason/confirm dialog (replaces mobile-hostile window.prompt / window.confirm)
  const [reasonDialog, setReasonDialog] = useState<ReasonDialogState | null>(null);
  const [reasonText, setReasonText] = useState("");

  // Modal 1: Create backfill session
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createTag, setCreateTag] = useState("团本");
  const [createTime, setCreateTime] = useState(() => toLocalDateTimeInput(new Date()));
  const [createNote, setCreateNote] = useState("");
  const [createMembersText, setCreateMembersText] = useState("");
  const [createShots, setCreateShots] = useState<Array<{ squad: string; image_url: string }>>([]);
  const [autoCropUpload, setAutoCropUpload] = useState(true);

  // Modal 2: Edit session metadata
  const [editingMetaSession, setEditingMetaSession] = useState<AttendanceSession | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editTag, setEditTag] = useState("");
  const [editTime, setEditTime] = useState("");
  const [editNote, setEditNote] = useState("");

  // Modal 3: Manual +/- members
  const [adjustSessionId, setAdjustSessionId] = useState<string | null>(null);
  const [addMemberName, setAddMemberName] = useState("");
  const [addMemberPersonId, setAddMemberPersonId] = useState("");
  const [adjustNote, setAdjustNote] = useState("");

  // Modal 4: Upload shot to existing session (or replace an existing incomplete shot!)
  const [shotTargetSession, setShotTargetSession] = useState<AttendanceSession | null>(null);
  const [replaceTargetShot, setReplaceTargetShot] = useState<AttendanceShot | null>(null);
  const [shotKind, setShotKind] = useState<"roster" | "vip">("roster");
  const [shotSquadLabel, setShotSquadLabel] = useState("补录截图");
  const [shotNote, setShotNote] = useState("");
  const shotFileInputRef = useRef<HTMLInputElement | null>(null);

  // Modal 6: Merge two sessions (e.g. undo accidental "开启新场次" after already capturing!)
  const [mergeSourceSession, setMergeSourceSession] = useState<AttendanceSession | null>(null);
  const [mergeTargetSessionId, setMergeTargetSessionId] = useState("");
  const [mergeSessionNote, setMergeSessionNote] = useState("");
  // Modal 5: Rename / Merge / Collision-Split Person
  const [renamePersonId, setRenamePersonId] = useState<string | null>(null);
  const [renameMode, setRenameMode] = useState<"rename" | "merge">("rename");
  const [renameNewName, setRenameNewName] = useState("");
  const [mergeTargetPid, setMergeTargetPid] = useState("");
  const [renameNote, setRenameNote] = useState("");
  const [saveOcrFix, setSaveOcrFix] = useState(false);
  const [enableSplit, setEnableSplit] = useState(false);
  const [splitSelectedSids, setSplitSelectedSids] = useState<Set<string>>(new Set());
  const [splitCutoffDate, setSplitCutoffDate] = useState("");

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3200);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/gmzz", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as AttendanceStore;
      setStore(data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "加载考勤数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Auto-restore remembered admin session (especially helpful on mobile & WeChat!)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(ADMIN_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { pass?: string; exp?: number };
      if (!parsed?.pass || !parsed?.exp || Date.now() > parsed.exp) {
        localStorage.removeItem(ADMIN_STORAGE_KEY);
        return;
      }
      fetch("/api/gmzz", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-gmzz-admin": parsed.pass },
        body: JSON.stringify({ action: "verify_admin" }),
      })
        .then((r) => {
          if (r.ok) {
            setAdminPass(parsed.pass || "");
            setIsAdmin(true);
          } else {
            localStorage.removeItem(ADMIN_STORAGE_KEY);
          }
        })
        .catch(() => {});
    } catch {
      // ignore storage errors
    }
  }, []);

  const peopleById = useMemo(() => {
    const m = new Map<string, PersonProfile>();
    for (const p of store?.people || []) m.set(p.id, p);
    return m;
  }, [store]);

  const activeSessionsAll = useMemo(
    () =>
      [...(store?.sessions || [])]
        .filter((s) => !s.deleted_at)
        .sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()),
    [store]
  );

  const trashedSessions = useMemo(
    () =>
      [...(store?.sessions || [])]
        .filter((s) => Boolean(s.deleted_at))
        .sort(
          (a, b) =>
            new Date(b.deleted_at || b.started_at).getTime() -
            new Date(a.deleted_at || a.started_at).getTime()
        ),
    [store]
  );

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const sess of activeSessionsAll) {
      if (sess.tag && sess.tag.trim()) s.add(sess.tag.trim());
    }
    return Array.from(s);
  }, [activeSessionsAll]);

  const filteredSessions = useMemo(() => {
    const now = new Date();
    let startMs = 0;
    let endMs = Infinity;

    if (datePreset === "week") {
      const d = new Date(now);
      const day = d.getDay() === 0 ? 7 : d.getDay();
      d.setDate(d.getDate() - (day - 1));
      d.setHours(0, 0, 0, 0);
      startMs = d.getTime();
    } else if (datePreset === "month") {
      const d = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      startMs = d.getTime();
    } else if (datePreset === "custom") {
      if (customStart) startMs = new Date(`${customStart}T00:00:00`).getTime();
      if (customEnd) endMs = new Date(`${customEnd}T23:59:59`).getTime();
    }

    return activeSessionsAll.filter((sess) => {
      if (tagFilter !== "all" && (sess.tag || "") !== tagFilter) return false;
      const t = new Date(sess.started_at).getTime();
      if (!Number.isNaN(t)) {
        if (t < startMs || t > endMs) return false;
      }
      return true;
    });
  }, [activeSessionsAll, datePreset, customStart, customEnd, tagFilter]);

  const memberStats = useMemo<MemberStat[]>(() => {
    const totalSess = filteredSessions.length;
    const map = new Map<string, { attended: Set<string>; vipSessions: Set<string>; lastDate: string }>();

    for (const sess of filteredSessions) {
      for (const e of sess.entries || []) {
        let rec = map.get(e.person_id);
        if (!rec) {
          rec = { attended: new Set<string>(), vipSessions: new Set<string>(), lastDate: sess.started_at };
          map.set(e.person_id, rec);
        }
        rec.attended.add(sess.id);
        if (e.vip) rec.vipSessions.add(sess.id);
        if (new Date(sess.started_at).getTime() > new Date(rec.lastDate).getTime()) {
          rec.lastDate = sess.started_at;
        }
      }
    }

    const q = search.trim().toLowerCase();
    const list: MemberStat[] = [];
    for (const [pid, rec] of map.entries()) {
      const person = peopleById.get(pid);
      const name = person?.name || pid;
      const aliases = person?.aliases || [];
      if (q) {
        const hitName = name.toLowerCase().includes(q);
        const hitAlias = aliases.some((a) => a.toLowerCase().includes(q));
        if (!hitName && !hitAlias) continue;
      }
      const count = rec.attended.size;
      const vipCount = rec.vipSessions.size;
      list.push({
        personId: pid,
        name,
        aliases,
        count,
        vipCount,
        score: count + vipCount,
        missed: Math.max(0, totalSess - count),
        rate: totalSess > 0 ? (count / totalSess) * 100 : 0,
        lastDate: rec.lastDate,
        attendedSessionIds: rec.attended,
      });
    }

    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === "score")
        cmp = a.score - b.score || a.vipCount - b.vipCount || a.count - b.count || a.name.localeCompare(b.name, "zh-CN");
      else if (sortField === "count") cmp = a.count - b.count || a.score - b.score || a.name.localeCompare(b.name, "zh-CN");
      else if (sortField === "vipCount") cmp = a.vipCount - b.vipCount || a.score - b.score || a.name.localeCompare(b.name, "zh-CN");
      else if (sortField === "rate") cmp = a.rate - b.rate || a.score - b.score;
      else if (sortField === "lastDate")
        cmp = new Date(a.lastDate).getTime() - new Date(b.lastDate).getTime();
      else cmp = a.name.localeCompare(b.name, "zh-CN");
      return sortAsc ? cmp : -cmp;
    });

    return list;
  }, [filteredSessions, peopleById, search, sortField, sortAsc]);

  const summary = useMemo(() => {
    const totalSessions = filteredSessions.length;
    const totalCheckins = filteredSessions.reduce((acc, s) => acc + (s.entries?.length || 0), 0);
    const uniqueSet = new Set<string>();
    for (const s of filteredSessions) {
      for (const e of s.entries || []) uniqueSet.add(e.person_id);
    }
    const avg = totalSessions > 0 ? totalCheckins / totalSessions : 0;
    return { totalSessions, uniqueMembers: uniqueSet.size, totalCheckins, avg };
  }, [filteredSessions]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortAsc((v) => !v);
    else {
      setSortField(field);
      setSortAsc(field === "name");
    }
  };

  const exportCsv = () => {
    const header = ["排名", "成员名称", "曾用名", "总积分", "出勤分", "VIP加分", "总场次", "出勤率", "最近出勤"];
    const rows = memberStats.map((m, idx) => [
      String(idx + 1),
      m.name,
      m.aliases.join(" / "),
      String(m.score),
      String(m.count),
      String(m.vipCount),
      String(filteredSessions.length),
      `${m.rate.toFixed(1)}%`,
      formatDateTime(m.lastDate),
    ]);
    const csv = "\uFEFF" + [header, ...rows].map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `诡秘之主_团队考勤_${toDayStr(new Date())}.csv`;
    a.click();
    notify("已导出 CSV 卷宗（含总积分与 VIP 加分）");
  };

  // Admin API helpers
  const adminCall = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch("/api/gmzz", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-gmzz-admin": adminPass,
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.store) setStore(data.store);
      return data;
    } finally {
      setBusy(false);
    }
  };

  const uploadShotFile = async (
    file: File,
    sessionId: string,
    cropOverride?: boolean
  ): Promise<{ url: string; sizeKb: number }> => {
    const shouldCrop = typeof cropOverride === "boolean" ? cropOverride : autoCropUpload;
    const compressed = await prepareCompressedShotFile(file, shouldCrop, 1280);
    const fd = new FormData();
    fd.append("file", compressed);
    fd.append("session_id", sessionId);
    const res = await fetch("/api/gmzz/upload", {
      method: "POST",
      headers: { "x-gmzz-admin": adminPass },
      body: fd,
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || `上传失败 HTTP ${res.status}`);
    return { url: String(data.image_url), sizeKb: Math.max(1, Math.round(compressed.size / 1024)) };
  };

  // Mobile-friendly Admin Login submit
  const handleLoginSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const p = loginInput.trim();
    if (!p) {
      setLoginErr("请输入管理员口令");
      return;
    }
    setBusy(true);
    setLoginErr("");
    try {
      const res = await fetch("/api/gmzz", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-gmzz-admin": p },
        body: JSON.stringify({ action: "verify_admin" }),
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "口令错误");
      setAdminPass(p);
      setIsAdmin(true);
      if (rememberLogin) {
        try {
          localStorage.setItem(ADMIN_STORAGE_KEY, JSON.stringify({ pass: p, exp: Date.now() + ADMIN_REMEMBER_MS }));
        } catch {}
      }
      setShowLoginModal(false);
      setLoginInput("");
      notify("已解锁管理权限");
    } catch (err: unknown) {
      setLoginErr(err instanceof Error ? err.message : "验证失败");
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutAdmin = () => {
    setIsAdmin(false);
    setAdminPass("");
    try {
      localStorage.removeItem(ADMIN_STORAGE_KEY);
    } catch {}
    notify("已退出管理模式");
  };

  // Create backfill session
  const openCreateSessionModal = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    setCreateTitle(`${pad(now.getMonth() + 1)}-${pad(now.getDate())} 团队考勤`);
    setCreateTag("团本");
    setCreateTime(toLocalDateTimeInput(now));
    setCreateNote("");
    setCreateMembersText("");
    setCreateShots([]);
    setShowCreateModal(true);
  };

  const handleCreateModalFilePick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      const uploaded: Array<{ squad: string; image_url: string }> = [];
      let totalKb = 0;
      for (let i = 0; i < files.length; i++) {
        const { url, sizeKb } = await uploadShotFile(files[i], "backfill");
        totalKb += sizeKb;
        const label =
          createShots.length + i === 0
            ? "一团"
            : createShots.length + i === 1
            ? "二团"
            : `补录${createShots.length + i + 1}`;
        uploaded.push({ squad: label, image_url: url });
      }
      setCreateShots((prev) => [...prev, ...uploaded]);
      notify(`已压缩上传 ${uploaded.length} 张截图（共 ${totalKb} KB）`);
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "上传截图失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitCreateSession = async () => {
    const members = createMembersText
      .split(/[\n,，、]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (members.length === 0 && createShots.length === 0) {
      notify("请至少填写成员或上传 1 张留档截图");
      return;
    }
    try {
      const startedIso = createTime ? new Date(createTime).toISOString() : new Date().toISOString();
      await adminCall({
        action: "create_session",
        title: createTitle.trim() || "手动补录考勤",
        tag: createTag.trim() || "团本",
        started_at: startedIso,
        note: createNote.trim(),
        members,
        shots: createShots,
      });
      setShowCreateModal(false);
      setView("sessions");
      notify("补录场次已归档");
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "补录失败");
    }
  };

  // Edit session metadata
  const openEditMeta = (sess: AttendanceSession) => {
    setEditingMetaSession(sess);
    setEditTitle(sess.title);
    setEditTag(sess.tag || "");
    const d = new Date(sess.started_at);
    setEditTime(Number.isNaN(d.getTime()) ? toLocalDateTimeInput(new Date()) : toLocalDateTimeInput(d));
    setEditNote(sess.note || "");
  };

  const handleSaveEditMeta = async () => {
    if (!editingMetaSession) return;
    try {
      await adminCall({
        action: "update_session",
        id: editingMetaSession.id,
        title: editTitle,
        tag: editTag,
        started_at: editTime ? new Date(editTime).toISOString() : editingMetaSession.started_at,
        note: editNote,
      });
      setEditingMetaSession(null);
      notify("场次信息已更新");
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "更新失败");
    }
  };

  // Manual +/- member
  const adjustSession = useMemo(
    () => (adjustSessionId ? store?.sessions.find((s) => s.id === adjustSessionId) || null : null),
    [adjustSessionId, store]
  );

  const handleAddMemberToSession = async () => {
    if (!adjustSession) return;
    if (!addMemberPersonId && !addMemberName.trim()) {
      notify("请选择已有成员或输入新成员名称");
      return;
    }
    try {
      await adminCall({
        action: "adjust_session_member",
        session_id: adjustSession.id,
        op: "add",
        person_id: addMemberPersonId || undefined,
        name: addMemberPersonId ? undefined : addMemberName.trim(),
        note: adjustNote.trim(),
      });
      setAddMemberName("");
      setAddMemberPersonId("");
      setAdjustNote("");
      notify("已手动补录并记入变动记录");
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "补录失败");
    }
  };

  const openRemoveMemberDialog = (personId: string, displayName: string) => {
    if (!adjustSession) return;
    const sessId = adjustSession.id;
    const sessTitle = adjustSession.title;
    setReasonText("");
    setReasonDialog({
      title: `移除成员：${displayName}`,
      description: `将从「${sessTitle}」中移出该成员，操作会自动写入公开变动记录。`,
      placeholder: "移除原因（选填，如：进团未参战）",
      confirmLabel: "确认移除",
      danger: true,
      onConfirm: async (reason) => {
        await adminCall({
          action: "adjust_session_member",
          session_id: sessId,
          op: "remove",
          person_id: personId,
          note: reason,
        });
        notify(`已移除【${displayName}】并留痕`);
      },
    });
  };

  const handleToggleMemberVip = async (personId: string, displayName: string, nextVip: boolean) => {
    if (!adjustSession) return;
    try {
      await adminCall({
        action: "adjust_session_member",
        session_id: adjustSession.id,
        op: "set_vip",
        person_id: personId,
        vip: nextVip,
      });
      notify(nextVip ? `已标【${displayName}】本场 VIP (+1分)` : `已取消【${displayName}】VIP 标记`);
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "操作失败");
    }
  };

  // Attach or replace shot on existing session
  const handleAttachShotToSession = async (files: FileList | null) => {
    if (!shotTargetSession || !files || files.length === 0) return;
    setBusy(true);
    try {
      const effectiveCrop = shotKind === "vip" ? false : autoCropUpload;
      if (replaceTargetShot) {
        const { url, sizeKb } = await uploadShotFile(
          files[0],
          shotTargetSession.id,
          replaceTargetShot.kind === "vip" ? false : autoCropUpload
        );
        await adminCall({
          action: "replace_session_shot",
          session_id: shotTargetSession.id,
          shot_id: replaceTargetShot.id,
          image_url: url,
          squad: shotSquadLabel.trim() || replaceTargetShot.squad || "留档截图",
          note: shotNote.trim(),
        });
        setShotTargetSession(null);
        setReplaceTargetShot(null);
        setShotNote("");
        notify(`已更新替换原截图（${sizeKb} KB）`);
        return;
      }
      let totalKb = 0;
      for (let i = 0; i < files.length; i++) {
        const { url, sizeKb } = await uploadShotFile(files[i], shotTargetSession.id, effectiveCrop);
        totalKb += sizeKb;
        const defaultLbl = shotKind === "vip" ? "VIP榜" : "补录截图";
        const label =
          files.length > 1 ? `${shotSquadLabel || defaultLbl}${i + 1}` : shotSquadLabel.trim() || defaultLbl;
        await adminCall({
          action: "add_session_shot",
          session_id: shotTargetSession.id,
          image_url: url,
          kind: shotKind,
          squad: label,
          note: shotNote.trim(),
        });
      }
      setShotTargetSession(null);
      setReplaceTargetShot(null);
      setShotNote("");
      notify(`已压缩补传 ${files.length} 张截图（共 ${totalKb} KB）`);
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "上传失败");
    } finally {
      setBusy(false);
    }
  };

  const openDeleteShotDialog = (sessId: string, shotId: string) => {
    setReasonText("");
    setReasonDialog({
      title: "移除留档截图",
      description: "确认从本场次中移除这张截图吗？",
      placeholder: "备注（选填）",
      confirmLabel: "确认移除",
      danger: true,
      onConfirm: async () => {
        await adminCall({ action: "delete_session_shot", session_id: sessId, shot_id: shotId });
        notify("已移除该截图");
      },
    });
  };

  // Soft-delete -> Trash Bin (in-page dialog, works great on mobile!)
  const openTrashSessionDialog = (sess: AttendanceSession) => {
    setReasonText("");
    setReasonDialog({
      title: `移入回收站：${sess.title}`,
      description: `整个活动档案（${sess.entries.length} 人名单与 ${sess.shots.length} 张截图）将移入回收站、移出考勤统计，不会真正删除，随时可一键恢复。`,
      placeholder: "移入回收站原因（选填，如：重复场次）",
      confirmLabel: "移入回收站",
      danger: true,
      onConfirm: async (reason) => {
        await adminCall({ action: "trash_session", id: sess.id, note: reason });
        notify("已移入回收站（随时可恢复）");
      },
    });
  };

  const handleMergeSessionsSubmit = async () => {
    if (!mergeSourceSession || !mergeTargetSessionId) {
      notify("请选择要并入的目标场次");
      return;
    }
    try {
      await adminCall({
        action: "merge_sessions",
        source_id: mergeSourceSession.id,
        target_id: mergeTargetSessionId,
        note: mergeSessionNote.trim(),
      });
      setMergeSourceSession(null);
      setMergeTargetSessionId("");
      setMergeSessionNote("");
      notify("已合并场次，原场次已保留在回收站中");
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "合并场次失败");
    }
  };

  const handleRestoreSession = async (sess: AttendanceSession) => {
    try {
      await adminCall({ action: "restore_session", id: sess.id });
      notify(`已恢复场次「${sess.title}」`);
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "恢复失败");
    }
  };

  // Rename / Merge / Collision-Split modal
  const renamePerson = useMemo(
    () => (renamePersonId ? peopleById.get(renamePersonId) || null : null),
    [renamePersonId, peopleById]
  );

  const renamePersonSessions = useMemo(() => {
    if (!renamePersonId || !store) return [];
    return [...store.sessions]
      .filter((s) => !s.deleted_at && s.entries.some((e) => e.person_id === renamePersonId))
      .sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime());
  }, [renamePersonId, store]);

  const openRenameModal = (pid: string) => {
    const p = peopleById.get(pid);
    if (!p) return;
    const sids = activeSessionsAll
      .filter((s) => s.entries.some((e) => e.person_id === pid))
      .map((s) => s.id);
    setRenamePersonId(pid);
    setRenameMode("rename");
    setRenameNewName("");
    setMergeTargetPid("");
    setRenameNote("");
    setSaveOcrFix(false);
    setEnableSplit(false);
    setSplitSelectedSids(new Set(sids));
    setSplitCutoffDate("");
  };

  const applySplitCutoff = (dateStr: string) => {
    setSplitCutoffDate(dateStr);
    if (!dateStr) return;
    const cutoffEnd = new Date(`${dateStr}T23:59:59`).getTime();
    const next = new Set<string>();
    for (const s of renamePersonSessions) {
      if (new Date(s.started_at).getTime() <= cutoffEnd) next.add(s.id);
    }
    setSplitSelectedSids(next);
  };

  const handleSubmitRenameOrMerge = async () => {
    if (!renamePerson) return;
    if (renameMode === "rename" && !renameNewName.trim()) {
      notify("请输入新名字");
      return;
    }
    if (renameMode === "merge" && !mergeTargetPid) {
      notify("请选择要合并到的目标成员");
      return;
    }
    try {
      const payload: Record<string, unknown> = {
        action: "rename_or_merge_person",
        person_id: renamePerson.id,
        note: renameNote.trim(),
        save_ocr_fix: saveOcrFix && !enableSplit,
      };
      if (renameMode === "merge") {
        payload.target_person_id = mergeTargetPid;
      } else {
        payload.new_name = renameNewName.trim();
      }
      if (enableSplit) {
        payload.session_ids = Array.from(splitSelectedSids);
      }
      await adminCall(payload);
      if (renameMode === "merge" && selectedPersonId === renamePerson.id && !enableSplit) {
        setSelectedPersonId(mergeTargetPid);
      }
      setRenamePersonId(null);
      notify(saveOcrFix && !enableSplit ? "已纠正并记住 OCR 规则" : "改名 / 合并已完成并留痕");
    } catch (e: unknown) {
      notify(e instanceof Error ? e.message : "操作失败");
    }
  };

  const selectedPerson = selectedPersonId ? peopleById.get(selectedPersonId) || null : null;
  const selectedStat = useMemo(
    () => (selectedPersonId ? memberStats.find((m) => m.personId === selectedPersonId) || null : null),
    [selectedPersonId, memberStats]
  );

  const openLightbox = (next: LightboxState) => {
    setLightboxZoomed(false);
    setLightbox(next);
  };

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown className="w-3.5 h-3.5 text-[#6b5d49] inline ml-1" />;
    return sortAsc ? (
      <ArrowUp className="w-3.5 h-3.5 text-[#dfba70] inline ml-1" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-[#dfba70] inline ml-1" />
    );
  };

  const showTrashTab = isAdmin || trashedSessions.length > 0;

  return (
    <div className="min-h-screen bg-[#0c0a0f] text-[#eee4d2] selection:bg-[#c8a052]/30 pb-[env(safe-area-inset-bottom)]">
      {/* Subtle Foggy Backlund Night + Crimson Moon ambient backdrop */}
      <div className="fixed inset-0 pointer-events-none bg-[radial-gradient(ellipse_70%_50%_at_12%_0%,rgba(202,162,86,0.09),transparent_58%),radial-gradient(ellipse_60%_45%_at_92%_6%,rgba(165,36,48,0.10),transparent_55%),radial-gradient(ellipse_50%_40%_at_50%_100%,rgba(92,70,40,0.06),transparent_60%)]" />

      <div className="relative max-w-5xl mx-auto px-3.5 sm:px-6 py-4 sm:py-9">
        {/* Clean Victorian Occult Header (Mobile-optimized single/compact stack) */}
        <header className="relative flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4 pb-4 sm:pb-5 border-b border-[#32281d]">
          <div className="flex items-start gap-2.5 sm:gap-3">
            <div className="mt-0.5">
              <LotmSigil />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1
                  className="text-lg sm:text-2xl font-semibold tracking-wide text-[#f1d596] leading-tight"
                  style={{ fontFamily: 'var(--font-ui-display), "Songti SC", "Noto Serif SC", Georgia, serif' }}
                >
                  诡秘之主 · 团队考勤名册
                </h1>
                <Link
                  href="/"
                  className="inline-flex items-center gap-0.5 text-[11px] font-mono text-[#7c6f5c] hover:text-[#dfba70] transition"
                >
                  <ArrowLeft className="w-3 h-3" />
                  xuxuxu.com
                </Link>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-[#9c8e78]">
                <span>
                  共 <strong className="text-[#f0e6d2] font-mono">{summary.totalSessions}</strong> 场
                </span>
                <span className="text-[#52432f]">✦</span>
                <span>
                  参与 <strong className="text-[#f0e6d2] font-mono">{summary.uniqueMembers}</strong> 人
                </span>
                <span className="text-[#52432f]">✦</span>
                <span>
                  场均 <strong className="text-[#f0e6d2] font-mono">{summary.avg.toFixed(1)}</strong> 人
                </span>
                {store?.updated_at && (
                  <>
                    <span className="hidden sm:inline text-[#52432f]">✦</span>
                    <span className="hidden sm:inline whitespace-nowrap font-mono text-[11px] text-[#847764]">
                      更新于 {formatShortDate(store.updated_at)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto pb-0.5">
            <button
              onClick={loadData}
              disabled={loading}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[#17131a] hover:bg-[#221c26] active:scale-[0.98] border border-[#3a2f22] text-[#dfd2bc] transition cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              刷新
            </button>
            <button
              onClick={exportCsv}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[#17131a] hover:bg-[#221c26] active:scale-[0.98] border border-[#3a2f22] text-[#dfd2bc] transition cursor-pointer shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              导出
            </button>
            {isAdmin ? (
              <>
                <button
                  onClick={openCreateSessionModal}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] hover:from-[#e4be70] hover:to-[#c49743] active:scale-[0.98] text-[#171108] shadow-sm transition cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  补录场次
                </button>
                <button
                  onClick={handleLogoutAdmin}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[#182a21] border border-[#34644b] text-[#8be0ae] hover:bg-[#20372b] transition cursor-pointer shrink-0"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  管理中
                </button>
              </>
            ) : (
              <button
                onClick={() => {
                  setLoginErr("");
                  setShowLoginModal(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg bg-[#17131a] hover:bg-[#221c26] active:scale-[0.98] border border-[#3a2f22] text-[#b4a58d] transition cursor-pointer shrink-0"
              >
                <Lock className="w-3.5 h-3.5" />
                管理登录
              </button>
            )}
          </div>
        </header>

        {/* Compact Single Toolbar (Mobile horizontal-scroll tabs + 16px anti-zoom inputs) */}
        <section className="mt-4 sm:mt-5 flex flex-col gap-2.5 sm:gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            {/* Scrollable single-line Tabs */}
            <div className="overflow-x-auto -mx-3.5 px-3.5 sm:mx-0 sm:px-0">
              <div className="inline-flex whitespace-nowrap rounded-lg bg-[#141117] border border-[#2d241b] p-0.5">
                {[
                  { id: "members" as ViewMode, label: "成员统计", icon: Users },
                  { id: "sessions" as ViewMode, label: "场次留档", icon: Camera },
                  {
                    id: "logs" as ViewMode,
                    label: `变动记录${store?.logs?.length ? ` (${store.logs.length})` : ""}`,
                    icon: History,
                  },
                  ...(showTrashTab
                    ? [
                        {
                          id: "trash" as ViewMode,
                          label: `回收站${trashedSessions.length ? ` (${trashedSessions.length})` : ""}`,
                          icon: Trash2,
                        },
                      ]
                    : []),
                ].map((t) => {
                  const Icon = t.icon;
                  const active = view === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => setView(t.id)}
                      className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-md text-xs font-medium transition cursor-pointer ${
                        active
                          ? "bg-[#2a2118] text-[#f1d596] border border-[#5d4729]/70"
                          : "text-[#9c8e78] hover:text-[#eee4d2] border border-transparent"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Search + Date + Tag */}
            {(view === "members" || view === "sessions") && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:flex-initial justify-end">
                <div className="relative w-full sm:w-48">
                  <Search className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[#7c6e5b] absolute left-3 sm:left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜名字 / 曾用名..."
                    className="w-full min-h-[38px] sm:min-h-0 pl-9 sm:pl-8 pr-8 sm:pr-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#141117] border border-[#32281d] text-[#eee4d2] placeholder-[#6e614f] focus:outline-none focus:border-[#c8a258]"
                  />
                  {search && (
                    <button
                      onClick={() => setSearch("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#8c7e6a] hover:text-[#eee4d2] cursor-pointer"
                      aria-label="清空搜索"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex-1 sm:flex-initial grid grid-cols-4 sm:inline-flex rounded-lg bg-[#141117] border border-[#32281d] p-0.5 text-xs">
                    {[
                      { id: "all" as DatePreset, label: "全部" },
                      { id: "week" as DatePreset, label: "本周" },
                      { id: "month" as DatePreset, label: "本月" },
                      { id: "custom" as DatePreset, label: "自定义" },
                    ].map((p) => (
                      <button
                        key={p.id}
                        onClick={() => setDatePreset(p.id)}
                        className={`min-h-[32px] sm:min-h-0 px-2.5 py-1 rounded-md transition cursor-pointer text-center ${
                          datePreset === p.id
                            ? "bg-[#302519] text-[#f1d596] font-medium"
                            : "text-[#988974] hover:text-[#eee4d2]"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  {allTags.length > 1 && (
                    <select
                      value={tagFilter}
                      onChange={(e) => setTagFilter(e.target.value)}
                      className="min-h-[36px] sm:min-h-0 px-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#141117] border border-[#32281d] text-[#eee4d2] focus:outline-none focus:border-[#c8a258]"
                    >
                      <option value="all">全部活动</option>
                      {allTags.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )}
          </div>

          {(view === "members" || view === "sessions") && datePreset === "custom" && (
            <div className="flex items-center justify-between sm:justify-end gap-2 text-xs">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="flex-1 sm:flex-initial px-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#141117] border border-[#32281d] text-[#eee4d2]"
              />
              <span className="text-[#7c6e5b]">至</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="flex-1 sm:flex-initial px-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#141117] border border-[#32281d] text-[#eee4d2]"
              />
            </div>
          )}
        </section>

        {error && (
          <div className="mt-4 rounded-lg bg-[#2c1317] border border-[#6e2932] px-3.5 py-2.5 text-xs text-[#f5a3aa]">
            加载失败：{error}
          </div>
        )}

        {/* Main Content */}
        <main className="mt-4">
          {loading && !store ? (
            <div className="rounded-xl bg-[#151218]/90 border border-[#2f251c] py-16 text-center text-xs text-[#8f816d]">
              正在翻阅灰雾之上的考勤卷宗...
            </div>
          ) : view === "logs" ? (
            /* VIEW 3: Audit Logs */
            <div className="rounded-xl bg-[#151218]/90 border border-[#2f251c] overflow-hidden">
              {!store?.logs || store.logs.length === 0 ? (
                <div className="py-16 text-center text-xs text-[#80725f]">暂无手动加减、补录、回收或改名记录</div>
              ) : (
                <ul className="divide-y divide-[#241d17]">
                  {store.logs.map((lg) => (
                    <li
                      key={lg.id}
                      className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 hover:bg-[#1b1720]/70 transition"
                    >
                      <div className="text-xs text-[#e6dac5] leading-relaxed">
                        <span className="text-[#c8a258] mr-1.5">✦</span>
                        <span className="font-medium">{lg.summary}</span>
                        {lg.note && (
                          <span className="ml-2 inline-block px-2 py-0.5 rounded bg-[#211b15] border border-[#382d20] text-[#b3a48d] text-[11px]">
                            备注：{lg.note}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono text-[#7c6e5c] whitespace-nowrap shrink-0">
                        {formatDateTime(lg.at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : view === "trash" ? (
            /* VIEW 4: Soft-Deleted Sessions Trash Bin */
            <div className="space-y-4">
              <div className="rounded-lg bg-[#19131a] border border-[#3a2b24] px-3.5 py-2.5 text-xs text-[#b5a58e] leading-relaxed">
                <span className="text-[#dfba70] mr-1.5">✦</span>
                回收站保存所有已移出的团队活动完整档案（含人员名单与留档截图），不计入考勤统计，随时可一键恢复。
              </div>

              {trashedSessions.length === 0 ? (
                <div className="rounded-xl bg-[#151218]/90 border border-[#2f251c] py-16 text-center text-xs text-[#7f725f]">
                  回收站为空
                </div>
              ) : (
                trashedSessions.map((sess) => (
                  <div
                    key={sess.id}
                    className="rounded-xl bg-[#151218]/85 border border-[#3c272a] p-4 sm:p-5 opacity-95"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#291e20]">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] px-2 py-0.5 rounded bg-[#33181c] border border-[#6b2a32] text-[#f2a0a6]">
                            已进回收站
                          </span>
                          <h3 className="text-sm sm:text-base font-semibold text-[#e6d5b8] line-through decoration-[#8a454b]">
                            {sess.title}
                          </h3>
                          {sess.tag && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#241d16] text-[#c7b391]">
                              {sess.tag}
                            </span>
                          )}
                          <span className="text-xs font-mono text-[#a3947d]">{sess.entries.length} 人</span>
                        </div>
                        <div className="text-[11px] sm:text-xs text-[#8a7c69] font-mono mt-1 leading-relaxed">
                          原活动：{formatDateTime(sess.started_at)} · 移入：{formatDateTime(sess.deleted_at || "")}
                          {sess.deleted_note ? ` · 原因：${sess.deleted_note}` : ""}
                        </div>
                      </div>

                      {isAdmin && (
                        <button
                          onClick={() => handleRestoreSession(sess)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-[#1b3326] hover:bg-[#234331] border border-[#3a7554] text-[#9be7b9] transition cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          一键恢复
                        </button>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {sess.entries.map((e) => {
                        const p = peopleById.get(e.person_id);
                        return (
                          <span
                            key={e.person_id}
                            className="px-2 py-0.5 rounded text-xs bg-[#1c171f] border border-[#2f2622] text-[#b4a691]"
                          >
                            {p?.name || e.name_at_time}
                          </span>
                        );
                      })}
                    </div>

                    {sess.shots && sess.shots.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-[#261d1e] grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {sess.shots.map((sh, i) => (
                          <div
                            key={sh.id || i}
                            onClick={() =>
                              openLightbox({
                                url: sh.image_url,
                                caption: `[回收站] ${sess.title} · ${sh.squad || `图 ${i + 1}`}`,
                              })
                            }
                            className="cursor-zoom-in rounded-lg overflow-hidden border border-[#352826] bg-[#0b090d]"
                          >
                            <div className="aspect-[2.45/1] w-full flex items-center justify-center">
                              <img src={sh.image_url} alt={sh.squad || "留档"} className="w-full h-full object-contain" />
                            </div>
                            <div className="px-2.5 py-1 text-[11px] text-[#988a75] bg-[#141016] flex justify-between">
                              <span>{sh.squad || `名单图 ${i + 1}`}</span>
                              <span className="font-mono">{sh.names?.length || 0} 人</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          ) : filteredSessions.length === 0 ? (
            <div className="rounded-xl bg-[#151218]/90 border border-[#2f251c] py-16 text-center text-xs text-[#80725f]">
              当前筛选范围内暂无考勤记录
            </div>
          ) : view === "members" ? (
            /* VIEW 1: Mobile Touch Cards (<640px) + Desktop Sortable Table (>=640px) */
            <div>
              {/* Mobile Compact Sort Bar */}
              <div className="flex sm:hidden items-center justify-between mb-2 px-0.5 text-[11px] text-[#968872]">
                <span>共 {memberStats.length} 人 · 点击查红框原图</span>
                <div className="inline-flex items-center gap-1">
                  {[
                    { id: "score" as SortField, label: "总分" },
                    { id: "count" as SortField, label: "出勤" },
                    { id: "vipCount" as SortField, label: "VIP" },
                    { id: "name" as SortField, label: "名字" },
                  ].map((s) => (
                    <button
                      key={s.id}
                      onClick={() => toggleSort(s.id)}
                      className={`px-2 py-1 rounded border transition cursor-pointer ${
                        sortField === s.id
                          ? "bg-[#2a2118] border-[#5d4729] text-[#f1d596]"
                          : "bg-[#141117] border-[#2c231a] text-[#8d7f6a]"
                      }`}
                    >
                      {s.label}
                      {sortField === s.id ? (sortAsc ? " ↑" : " ↓") : ""}
                    </button>
                  ))}
                </div>
              </div>

              {/* Mobile Card List (Zero Horizontal Scroll!) */}
              <div className="sm:hidden rounded-xl bg-[#151218]/92 border border-[#32281d] divide-y divide-[#231c16] overflow-hidden">
                {memberStats.map((m, idx) => (
                  <div
                    key={m.personId}
                    onClick={() => setSelectedPersonId(m.personId)}
                    className="px-3.5 py-3 flex items-center justify-between gap-3 active:bg-[#231d28] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-xs text-[#736654] w-5 shrink-0">{idx + 1}</span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-[#f2e8d5] truncate">{m.name}</span>
                          {m.aliases.length > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#211b15] border border-[#362b1f] text-[#a6967f]">
                              曾: {m.aliases.join("/")}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[#7c6f5d] mt-0.5">
                          最近 {formatShortDate(m.lastDate)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <div className="text-right">
                        <div className="font-mono text-xs flex items-center justify-end gap-1.5">
                          <span className="font-bold text-[#f3d48c]">{m.score}分</span>
                          {m.vipCount > 0 && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] px-1 py-0.5 rounded bg-[#2d2213] border border-[#6e5124] text-[#f5cd73]">
                              ★{m.vipCount}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-[#8f816d] mt-0.5">
                          出勤 {m.count}/{filteredSessions.length} · {m.rate.toFixed(0)}%
                        </div>
                      </div>
                      {isAdmin && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openRenameModal(m.personId);
                          }}
                          className="p-2 rounded-lg bg-[#231c15] border border-[#443521] text-[#dfba70] active:bg-[#32271b] cursor-pointer"
                          title="改名/合并"
                        >
                          <GitMerge className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {memberStats.length === 0 && (
                  <div className="py-12 text-center text-xs text-[#7d705e]">没有匹配的成员</div>
                )}
              </div>

              {/* Desktop Sortable Table */}
              <div className="hidden sm:block rounded-xl bg-[#151218]/92 border border-[#32281d] overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.35)]">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#2c231a] bg-[#120f15] text-xs text-[#9c8e78]">
                        <th className="py-2.5 px-4 w-12 font-medium">#</th>
                        <th
                          className="py-2.5 px-4 font-medium cursor-pointer hover:text-[#f1d596]"
                          onClick={() => toggleSort("name")}
                        >
                          成员 <SortIcon field="name" />
                        </th>
                        <th
                          className="py-2.5 px-4 font-medium cursor-pointer hover:text-[#f1d596] whitespace-nowrap"
                          onClick={() => toggleSort("score")}
                        >
                          总积分 <SortIcon field="score" />
                        </th>
                        <th
                          className="py-2.5 px-4 font-medium cursor-pointer hover:text-[#f1d596] whitespace-nowrap"
                          onClick={() => toggleSort("count")}
                        >
                          出勤 (+1) <SortIcon field="count" />
                        </th>
                        <th
                          className="py-2.5 px-4 font-medium cursor-pointer hover:text-[#f1d596] whitespace-nowrap"
                          onClick={() => toggleSort("vipCount")}
                        >
                          VIP (+1) <SortIcon field="vipCount" />
                        </th>
                        <th
                          className="py-2.5 px-4 font-medium cursor-pointer hover:text-[#f1d596] min-w-[130px]"
                          onClick={() => toggleSort("rate")}
                        >
                          出勤率 <SortIcon field="rate" />
                        </th>
                        <th
                          className="py-2.5 px-4 font-medium cursor-pointer hover:text-[#f1d596] whitespace-nowrap"
                          onClick={() => toggleSort("lastDate")}
                        >
                          最近出勤 <SortIcon field="lastDate" />
                        </th>
                        {isAdmin && <th className="py-2.5 px-4 text-right font-medium">操作</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#231c16]">
                      {memberStats.map((m, idx) => (
                        <tr
                          key={m.personId}
                          onClick={() => setSelectedPersonId(m.personId)}
                          className="hover:bg-[#1f1a22]/90 transition cursor-pointer group"
                        >
                          <td className="py-2.5 px-4 font-mono text-xs text-[#736654]">{idx + 1}</td>
                          <td className="py-2.5 px-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-[#f2e8d5] group-hover:text-[#f4d48e] transition">
                                {m.name}
                              </span>
                              {m.aliases.length > 0 && (
                                <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#211b15] border border-[#362b1f] text-[#a6967f]">
                                  曾用名: {m.aliases.join("、")}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs whitespace-nowrap">
                            <span className="font-bold text-[#f4d48e] text-sm">{m.score}</span>
                            <span className="text-[#786b58] ml-0.5">分</span>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs whitespace-nowrap">
                            <span className="font-medium text-[#e6dac6]">{m.count}</span>
                            <span className="text-[#786b58]"> / {filteredSessions.length}</span>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs whitespace-nowrap">
                            {m.vipCount > 0 ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#2b2012] border border-[#6b4f23] text-[#f5cd73]">
                                ★ {m.vipCount}
                              </span>
                            ) : (
                              <span className="text-[#5e5344]">-</span>
                            )}
                          </td>
                          <td className="py-2.5 px-4">
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-1.5 rounded-full bg-[#241e18] overflow-hidden max-w-[120px]">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-[#a87d32] to-[#e6c477]"
                                  style={{ width: `${Math.min(100, m.rate)}%` }}
                                />
                              </div>
                              <span className="font-mono text-xs text-[#c7b8a0] w-10 text-right">
                                {m.rate.toFixed(0)}%
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-xs text-[#91836f] whitespace-nowrap">
                            {formatShortDate(m.lastDate)}
                          </td>
                          {isAdmin && (
                            <td
                              className="py-2.5 px-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                onClick={() => openRenameModal(m.personId)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md text-[#dfba70] hover:bg-[#2b2218] transition cursor-pointer"
                              >
                                <GitMerge className="w-3 h-3" />
                                改名/合并
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {memberStats.length === 0 && (
                  <div className="py-12 text-center text-xs text-[#7d705e]">没有匹配的成员</div>
                )}
              </div>
            </div>
          ) : (
            /* VIEW 2: Clean Session Cards & Uncropped Roster Archive */
            <div className="space-y-4">
              {filteredSessions.map((sess) => {
                const q = search.trim().toLowerCase();
                const shownEntries = q
                  ? sess.entries.filter((e) => {
                      const p = peopleById.get(e.person_id);
                      return (
                        (p?.name || e.name_at_time).toLowerCase().includes(q) ||
                        e.name_at_time.toLowerCase().includes(q) ||
                        (p?.aliases || []).some((a) => a.toLowerCase().includes(q))
                      );
                    })
                  : sess.entries;
                const sessLogs = (store?.logs || []).filter((l) => l.session_id === sess.id);

                return (
                  <div
                    key={sess.id}
                    className="rounded-xl bg-[#151218]/92 border border-[#32281d] p-3.5 sm:p-5 shadow-[0_10px_30px_rgba(0,0,0,0.3)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#261f17]">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm sm:text-base font-semibold text-[#f1d596]">{sess.title}</h3>
                          {sess.tag && (
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#241d15] border border-[#463623] text-[#d5b574]">
                              {sess.tag}
                            </span>
                          )}
                          <span className="text-xs font-mono text-[#8be0ae] bg-[#16271d] border border-[#2a523c] px-2 py-0.5 rounded-full">
                            {sess.entries.length} 人
                          </span>
                          {sess.entries.some((e) => e.vip) && (
                            <span className="text-xs font-mono text-[#f5cd73] bg-[#2a2012] border border-[#6b4f23] px-2 py-0.5 rounded-full">
                              ★ VIP {sess.entries.filter((e) => e.vip).length} 人
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#8a7d6a] font-mono mt-1">
                          {formatDateTime(sess.started_at)}
                          {sess.note ? ` · ${sess.note}` : ""}
                        </div>
                      </div>

                      {isAdmin && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            onClick={() => {
                              setAdjustSessionId(sess.id);
                              setAddMemberName("");
                              setAddMemberPersonId("");
                              setAdjustNote("");
                            }}
                            className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 text-xs rounded-md bg-[#261f16] border border-[#4f3d26] text-[#f1d596] hover:bg-[#33291c] cursor-pointer"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            加减人/VIP
                          </button>
                          <button
                            onClick={() => {
                              setReplaceTargetShot(null);
                              setShotKind("roster");
                              setShotTargetSession(sess);
                              setShotSquadLabel("补录截图");
                              setShotNote("");
                            }}
                            className="inline-flex items-center gap-1 min-h-[32px] px-2.5 py-1 text-xs rounded-md bg-[#1d1922] border border-[#382f27] text-[#dcd0ba] hover:bg-[#27222d] cursor-pointer"
                          >
                            <ImagePlus className="w-3.5 h-3.5" />
                            补传截图
                          </button>
                          {activeSessionsAll.length >= 2 && (
                            <button
                              onClick={() => {
                                setMergeSourceSession(sess);
                                const firstOther = activeSessionsAll.find((x) => x.id !== sess.id);
                                setMergeTargetSessionId(firstOther?.id || "");
                                setMergeSessionNote("");
                              }}
                              title="合并到另一场（误点新场次时使用）"
                              className="inline-flex items-center gap-1 min-h-[32px] px-2 py-1 text-xs rounded-md bg-[#1d1922] border border-[#382f27] text-[#c7b69b] hover:bg-[#27222d] cursor-pointer"
                            >
                              <GitMerge className="w-3.5 h-3.5" />
                              合并场次
                            </button>
                          )}
                          <button
                            onClick={() => openEditMeta(sess)}
                            title="编辑标题/时间"
                            className="inline-flex items-center gap-1 min-h-[32px] px-2 py-1 text-xs rounded-md text-[#9e907b] hover:bg-[#231d26] cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => openTrashSessionDialog(sess)}
                            title="移入回收站（不删除）"
                            className="inline-flex items-center gap-1 min-h-[32px] px-2 py-1 text-xs rounded-md text-[#e06c73] hover:bg-[#32171c] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Member Pills */}
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {shownEntries.map((e) => {
                        const p = peopleById.get(e.person_id);
                        const curName = p?.name || e.name_at_time;
                        const renamed = e.name_at_time && e.name_at_time !== curName;
                        return (
                          <button
                            key={e.person_id}
                            onClick={() => setSelectedPersonId(e.person_id)}
                            title={renamed ? `本场当时名：${e.name_at_time}` : "点击查看红框定位截图"}
                            className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs border transition cursor-pointer ${
                              e.vip
                                ? "bg-[#2c2112] border-[#8c672c] text-[#f8d98b] hover:border-[#f5cd73]"
                                : e.source === "manual"
                                ? "bg-[#2a2013] border-[#6b4f27] text-[#f3d18d] hover:border-[#dfba70]"
                                : "bg-[#1b1720] border-[#312822] text-[#e6dac6] hover:border-[#c8a258]/70 hover:text-[#f4d48e]"
                            }`}
                          >
                            {e.vip && <span className="mr-1 text-[#f5cd73]">★</span>}
                            {curName}
                            {e.source === "manual" && <span className="ml-1 text-[10px] text-[#dfba70]">补</span>}
                          </button>
                        );
                      })}
                      {shownEntries.length === 0 && (
                        <span className="text-xs text-[#7c6f5d]">暂无匹配成员</span>
                      )}
                    </div>

                    {/* Uncropped Roster Proof Gallery */}
                    {sess.shots && sess.shots.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-[#261f17]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {sess.shots.map((sh, i) => (
                            <div
                              key={sh.id || i}
                              className="group relative rounded-lg overflow-hidden border border-[#352b20] bg-[#0a090c] hover:border-[#c8a258]/60 transition"
                            >
                              <div
                                onClick={() =>
                                  openLightbox({
                                    url: sh.image_url,
                                    caption: `${sess.title} · ${sh.squad || `图 ${i + 1}`} (${formatDateTime(sh.captured_at)})`,
                                  })
                                }
                                className="cursor-zoom-in aspect-[2.45/1] w-full flex items-center justify-center overflow-hidden"
                              >
                                <img
                                  src={sh.image_url}
                                  alt={`${sess.title} ${sh.squad || i + 1}`}
                                  loading="lazy"
                                  className="w-full h-full object-contain group-hover:scale-[1.015] transition"
                                />
                              </div>
                              <div className="px-2.5 py-1.5 text-[11px] text-[#a59680] flex items-center justify-between bg-[#120f15] border-t border-[#292119]">
                                <span className="font-medium text-[#e2d2b7] inline-flex items-center gap-1.5">
                                  {sh.kind === "vip" && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#2d2111] border border-[#735322] text-[#f5cd73]">
                                      ★ VIP榜
                                    </span>
                                  )}
                                  <span>{sh.squad || (sh.kind === "vip" ? "VIP榜" : `名单图 ${i + 1}`)}</span>
                                </span>
                                <div className="flex items-center gap-2">
                                  {sh.names?.length > 0 && (
                                    <span className="font-mono text-[#dfba70]">{sh.names.length} 人</span>
                                  )}
                                  {isAdmin && (
                                    <>
                                      <button
                                        onClick={() => {
                                          setReplaceTargetShot(sh);
                                          setShotTargetSession(sess);
                                          setShotSquadLabel(sh.squad || `名单图 ${i + 1}`);
                                          setShotNote("");
                                        }}
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#241d15] border border-[#4a3924] text-[10px] text-[#dfba70] hover:bg-[#31271b] cursor-pointer"
                                        title="重新上传更完整的截图替代这张"
                                      >
                                        <RefreshCw className="w-2.5 h-2.5" />
                                        更新截图
                                      </button>
                                      <button
                                        onClick={() => openDeleteShotDialog(sess.id, sh.id)}
                                        className="p-1 text-[#d4666c] hover:text-[#ff858c] cursor-pointer"
                                        title="移除此截图"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Per-session compact audit strip */}
                    {sessLogs.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-[#261f17] space-y-1">
                        {sessLogs.slice(0, 5).map((lg) => (
                          <div key={lg.id} className="text-[11px] text-[#8f816d] flex items-center justify-between gap-2">
                            <span>
                              ✦ {lg.summary}
                              {lg.note ? `（${lg.note}）` : ""}
                            </span>
                            <span className="font-mono text-[#6c604f] shrink-0">{formatShortDate(lg.at)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </main>
      </div>

      {/* Single-Person Detail Drawer (Mobile full-width sheet + Clean Red Highlight Box) */}
      {selectedPerson && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/70 backdrop-blur-[2px]"
          onClick={() => setSelectedPersonId(null)}
        >
          <div
            className="w-full sm:max-w-lg bg-[#141118] h-full overflow-y-auto shadow-2xl border-l border-[#3e3121] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Drawer Header for easy mobile closing */}
            <div className="sticky top-0 z-10 bg-[#141118]/95 backdrop-blur px-4 sm:px-6 py-4 border-b border-[#2b2219] flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#dfba70] shrink-0" />
                  <h2 className="text-lg font-bold text-[#f4d48e] truncate">{selectedPerson.name}</h2>
                </div>
                {selectedPerson.aliases.length > 0 && (
                  <p className="text-xs text-[#9c8e78] mt-1">曾用名：{selectedPerson.aliases.join("、")}</p>
                )}
                {selectedStat && (
                  <p className="text-xs text-[#a59680] mt-1 font-mono">
                    总积分 <strong className="text-[#f4d48e]">{selectedStat.score} 分</strong>（出勤 {selectedStat.count}
                    {selectedStat.vipCount > 0 ? ` + VIP ${selectedStat.vipCount}` : ""}）· 出勤率{" "}
                    {selectedStat.rate.toFixed(0)}%
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {isAdmin && (
                  <button
                    onClick={() => openRenameModal(selectedPerson.id)}
                    className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1 text-xs font-medium rounded-md bg-[#282016] border border-[#523f25] text-[#f1d596] hover:bg-[#352a1d] cursor-pointer"
                  >
                    <GitMerge className="w-3.5 h-3.5" />
                    改名/合并
                  </button>
                )}
                <button
                  onClick={() => setSelectedPersonId(null)}
                  className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-[#241e28] text-[#b4a690] cursor-pointer"
                  aria-label="关闭"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-6 space-y-3 pb-10">
              {filteredSessions.map((sess) => {
                const entry = sess.entries.find((e) => e.person_id === selectedPerson.id);
                const attended = Boolean(entry);
                const matchNames = new Set([selectedPerson.name, entry?.name_at_time || "", ...selectedPerson.aliases]);
                const matchingShots = (sess.shots || []).filter(
                  (sh) =>
                    Boolean(findPersonBoxInShot(sh, selectedPerson, entry)) ||
                    sh.names?.some((nm) => matchNames.has(nm)) ||
                    (entry?.vip && sh.kind === "vip")
                );
                const showShots = matchingShots.length > 0 ? matchingShots : attended ? sess.shots || [] : [];

                return (
                  <div
                    key={sess.id}
                    className={`rounded-xl border p-3.5 ${
                      attended
                        ? "bg-[#19151e] border-[#382d20]"
                        : "bg-[#131016] border-[#261f18] opacity-65"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#f0e6d2] flex items-center gap-1.5">
                          {attended ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#75d99c] shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-[#695c4c] shrink-0" />
                          )}
                          <span className="truncate">{sess.title}</span>
                          {entry?.source === "manual" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#2c2113] text-[#e8c374] border border-[#5e4624] shrink-0">
                              手动补录
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#867966] font-mono mt-0.5">
                          {formatDateTime(sess.started_at)}
                          {entry && entry.name_at_time !== selectedPerson.name
                            ? ` · 当时名: ${entry.name_at_time}`
                            : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {entry?.vip && (
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#2c2112] text-[#f5cd73] border border-[#735322]">
                            ★ VIP +1
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                            attended ? "bg-[#172b20] text-[#8be0ae] border border-[#2c5740]" : "bg-[#1e191f] text-[#7c6f5e]"
                          }`}
                        >
                          {attended ? "实到 +1" : "未到"}
                        </span>
                      </div>
                    </div>

                    {showShots.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {showShots.map((sh, i) => {
                          const box = findPersonBoxInShot(sh, selectedPerson, entry);
                          return (
                            <div key={sh.id || i} className="space-y-1">
                              <AnnotatedShotImage
                                url={sh.image_url}
                                alt={`${sess.title} ${sh.squad || "留档"}`}
                                box={box}
                                compact
                                onClick={() =>
                                  openLightbox({
                                    url: sh.image_url,
                                    caption: `${sess.title} · ${sh.squad || `图 ${i + 1}`} · ${selectedPerson.name}`,
                                    highlightBox: box,
                                  })
                                }
                              />
                              <div className="flex items-center justify-between text-[11px] text-[#8b7d69]">
                                <span>
                                  {sh.squad || `名单图 ${i + 1}`}
                                  {box ? (
                                    <span className="ml-1.5 text-[#ff6b72]">● 红框已定位（点击放大）</span>
                                  ) : (
                                    <span className="ml-1.5">（点击放大核对）</span>
                                  )}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {store?.logs && store.logs.some((l) => l.person_id === selectedPerson.id) && (
                <div className="mt-5 pt-4 border-t border-[#2b2219]">
                  <div className="text-xs font-semibold text-[#dfba70] mb-2">相关变动记录</div>
                  <div className="space-y-1.5">
                    {store.logs
                      .filter((l) => l.person_id === selectedPerson.id)
                      .map((lg) => (
                        <div key={lg.id} className="text-[11px] text-[#9b8d77]">
                          <span className="font-mono text-[#6e614f] mr-1.5">{formatShortDate(lg.at)}</span>
                          {lg.summary}
                          {lg.note ? `（${lg.note}）` : ""}
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mobile-Friendly Admin Login Modal (NO window.prompt!) */}
      {showLoginModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setShowLoginModal(false)}
        >
          <form
            onSubmit={handleLoginSubmit}
            className="w-full max-w-sm rounded-xl bg-[#16131a] border border-[#4a3a25] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#dfba70]" />
                <h3 className="text-sm font-bold text-[#f1d596]">管理员验证</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowLoginModal(false)}
                className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-[#a89a84] mb-1.5">管理口令</label>
                <div className="relative">
                  <input
                    type={showLoginPass ? "text" : "password"}
                    autoComplete="current-password"
                    autoFocus
                    value={loginInput}
                    onChange={(e) => {
                      setLoginInput(e.target.value);
                      setLoginErr("");
                    }}
                    placeholder="输入管理员口令"
                    className="w-full min-h-[42px] pl-3 pr-10 py-2 text-base sm:text-sm rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2] focus:outline-none focus:border-[#c8a258]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#8a7c69] hover:text-[#eee4d2] cursor-pointer"
                    aria-label="切换密码显示"
                  >
                    {showLoginPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#a89a84] cursor-pointer py-0.5">
                <input
                  type="checkbox"
                  checked={rememberLogin}
                  onChange={(e) => setRememberLogin(e.target.checked)}
                />
                本机记住登录状态（7 天内免输口令）
              </label>

              {loginErr && (
                <div className="rounded-lg bg-[#2e1418] border border-[#6e2a33] px-3 py-2 text-xs text-[#f5a3aa]">
                  {loginErr}
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowLoginModal(false)}
                className="min-h-[38px] px-4 py-1.5 text-xs rounded-lg border border-[#382d20] text-[#a89a84] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[38px] px-5 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108] cursor-pointer"
              >
                {busy ? "验证中..." : "解锁管理"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* In-Page Confirm / Reason Dialog (Mobile-friendly replacement for window.prompt/confirm) */}
      {reasonDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setReasonDialog(null)}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-[#16131a] border border-[#4a3a25] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-[#f1d596]">{reasonDialog.title}</h3>
            <p className="mt-2 text-xs text-[#a89a84] leading-relaxed">{reasonDialog.description}</p>
            <input
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              placeholder={reasonDialog.placeholder}
              className="mt-3 w-full min-h-[40px] px-3 py-2 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2] focus:outline-none focus:border-[#c8a258]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setReasonDialog(null)}
                className="min-h-[38px] px-3.5 py-1.5 text-xs rounded-lg border border-[#382d20] text-[#a89a84] cursor-pointer"
              >
                取消
              </button>
              <button
                disabled={busy}
                onClick={async () => {
                  try {
                    await reasonDialog.onConfirm(reasonText.trim());
                    setReasonDialog(null);
                  } catch (e: unknown) {
                    notify(e instanceof Error ? e.message : "操作失败");
                  }
                }}
                className={`min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg cursor-pointer ${
                  reasonDialog.danger
                    ? "bg-[#9e2932] hover:bg-[#b5323c] text-[#fff5f5]"
                    : "bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108]"
                }`}
              >
                {busy ? "处理中..." : reasonDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 1: Create Backfill Session */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
          onClick={() => setShowCreateModal(false)}
        >
          <div
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-[#16131a] border border-[#4a3a25] p-4 sm:p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <h3 className="text-sm font-bold text-[#f1d596]">补录场次与留档截图</h3>
              <button onClick={() => setShowCreateModal(false)} className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#a89a84] mb-1">场次标题</label>
                  <input
                    value={createTitle}
                    onChange={(e) => setCreateTitle(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                  />
                </div>
                <div>
                  <label className="block text-[#a89a84] mb-1">活动标签</label>
                  <input
                    value={createTag}
                    onChange={(e) => setCreateTag(e.target.value)}
                    placeholder="如 团本 / 活动"
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#a89a84] mb-1">活动时间</label>
                  <input
                    type="datetime-local"
                    value={createTime}
                    onChange={(e) => setCreateTime(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[#a89a84] mb-1">备注（选填）</label>
                  <input
                    value={createNote}
                    onChange={(e) => setCreateNote(e.target.value)}
                    placeholder="如 昨晚漏截补录"
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                  />
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                  <label className="text-[#a89a84]">留档截图（自动 WebP 压缩存储）</label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[#9b8d77] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoCropUpload}
                      onChange={(e) => setAutoCropUpload(e.target.checked)}
                    />
                    自动裁剪 16:9 名单区
                  </label>
                </div>
                <label className="flex items-center justify-center gap-2 py-4 rounded-lg border border-dashed border-[#4d3d27] bg-[#110e14] hover:bg-[#1a1620] text-[#d6c5ab] cursor-pointer transition">
                  <Upload className="w-4 h-4 text-[#dfba70]" />
                  <span>{busy ? "压缩上传中..." : "点击选择图片上传到留档"}</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    disabled={busy}
                    onChange={(e) => handleCreateModalFilePick(e.target.files)}
                  />
                </label>
                {createShots.length > 0 && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {createShots.map((sh, idx) => (
                      <div key={idx} className="rounded-lg border border-[#382d20] overflow-hidden bg-[#100d13]">
                        <div className="aspect-[2.45/1] bg-black flex items-center justify-center">
                          <img src={sh.image_url} alt={sh.squad} className="w-full h-full object-contain" />
                        </div>
                        <div className="p-1.5 flex items-center gap-1">
                          <input
                            value={sh.squad}
                            onChange={(e) =>
                              setCreateShots((prev) =>
                                prev.map((item, j) => (j === idx ? { ...item, squad: e.target.value } : item))
                              )
                            }
                            className="flex-1 px-1.5 py-0.5 text-xs rounded bg-[#18141d] border border-[#342a1e] text-[#eee4d2]"
                          />
                          <button
                            onClick={() => setCreateShots((prev) => prev.filter((_, j) => j !== idx))}
                            className="text-[#e06c73] p-1 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[#a89a84] mb-1">成员名单（每行一人，或用逗号/顿号分隔）</label>
                <textarea
                  rows={5}
                  value={createMembersText}
                  onChange={(e) => setCreateMembersText(e.target.value)}
                  placeholder="张三&#10;李四&#10;王五"
                  className="w-full px-3 py-2 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2] font-mono"
                />
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setShowCreateModal(false)}
                className="min-h-[38px] px-3.5 py-1.5 text-xs rounded-lg border border-[#382d20] text-[#a89a84] hover:bg-[#201b24] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSubmitCreateSession}
                disabled={busy}
                className="min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108] cursor-pointer"
              >
                {busy ? "保存中..." : "保存补录"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Edit Session Metadata */}
      {editingMetaSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setEditingMetaSession(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-[#16131a] border border-[#4a3a25] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <h3 className="text-sm font-bold text-[#f1d596]">编辑场次信息</h3>
              <button onClick={() => setEditingMetaSession(null)} className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block text-[#a89a84] mb-1">标题</label>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
              <div>
                <label className="block text-[#a89a84] mb-1">标签</label>
                <input
                  value={editTag}
                  onChange={(e) => setEditTag(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
              <div>
                <label className="block text-[#a89a84] mb-1">时间</label>
                <input
                  type="datetime-local"
                  value={editTime}
                  onChange={(e) => setEditTime(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2] font-mono"
                />
              </div>
              <div>
                <label className="block text-[#a89a84] mb-1">备注</label>
                <input
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setEditingMetaSession(null)}
                className="min-h-[38px] px-3.5 py-1.5 text-xs rounded-lg border border-[#382d20] text-[#a89a84] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSaveEditMeta}
                disabled={busy}
                className="min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108] cursor-pointer"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Manual Add / Remove Members */}
      {adjustSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
          onClick={() => setAdjustSessionId(null)}
        >
          <div
            className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-xl bg-[#16131a] border border-[#4a3a25] p-4 sm:p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#f1d596] truncate">手动加减人员 · {adjustSession.title}</h3>
                <p className="text-[11px] text-[#8a7d6a] mt-0.5">每次增减都会自动写入公开变动记录</p>
              </div>
              <button onClick={() => setAdjustSessionId(null)} className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-3 p-3 rounded-lg bg-[#110e14] border border-[#32281d] space-y-2 text-xs">
              <div className="font-medium text-[#dfd0b8]">手动补录成员</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={addMemberPersonId}
                  onChange={(e) => {
                    setAddMemberPersonId(e.target.value);
                    if (e.target.value) setAddMemberName("");
                  }}
                  className="min-h-[38px] px-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#18141d] border border-[#382d20] text-[#eee4d2]"
                >
                  <option value="">-- 从已有档案选择 --</option>
                  {(store?.people || [])
                    .filter((p) => !adjustSession.entries.some((e) => e.person_id === p.id))
                    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.aliases.length > 0 ? `（曾用名: ${p.aliases.join("/")}）` : ""}
                      </option>
                    ))}
                </select>
                <input
                  value={addMemberName}
                  onChange={(e) => {
                    setAddMemberName(e.target.value);
                    if (e.target.value) setAddMemberPersonId("");
                  }}
                  placeholder="或输入新成员名（顿号多个）"
                  className="min-h-[38px] px-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#18141d] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
              <div className="flex gap-2">
                <input
                  value={adjustNote}
                  onChange={(e) => setAdjustNote(e.target.value)}
                  placeholder="原因备注（选填，如：掉线未截到）"
                  className="flex-1 min-h-[38px] px-2.5 py-1.5 text-base sm:text-xs rounded-lg bg-[#18141d] border border-[#382d20] text-[#eee4d2]"
                />
                <button
                  onClick={handleAddMemberToSession}
                  disabled={busy}
                  className="inline-flex items-center gap-1 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108] font-semibold cursor-pointer shrink-0"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  补录
                </button>
              </div>
            </div>

            <div className="mt-3 flex-1 overflow-y-auto">
              <div className="text-xs font-medium text-[#a89a84] mb-2">
                当前本场名单（{adjustSession.entries.length} 人 · 点 ★ 切换 VIP +1 分）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {adjustSession.entries.map((e) => {
                  const p = peopleById.get(e.person_id);
                  const nm = p?.name || e.name_at_time;
                  return (
                    <span
                      key={e.person_id}
                      className={`inline-flex items-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-md text-xs border ${
                        e.vip
                          ? "bg-[#2a2012] border-[#785725] text-[#f7d88a]"
                          : "bg-[#1c1821] border-[#342a21] text-[#e6dac6]"
                      }`}
                    >
                      <button
                        onClick={() => handleToggleMemberVip(e.person_id, nm, !e.vip)}
                        disabled={busy}
                        className={`p-0.5 transition cursor-pointer ${
                          e.vip ? "text-[#f5cd73]" : "text-[#5f5446] hover:text-[#dfba70]"
                        }`}
                        title={e.vip ? "点击取消本场 VIP (+1分)" : "点击标记本场 VIP (+1分)"}
                      >
                        <Star className={`w-3.5 h-3.5 ${e.vip ? "fill-current" : ""}`} />
                      </button>
                      <span>{nm}</span>
                      {e.source === "manual" && <span className="text-[10px] text-[#dfba70]">补</span>}
                      <button
                        onClick={() => openRemoveMemberDialog(e.person_id, nm)}
                        disabled={busy}
                        className="p-0.5 text-[#8a7c69] hover:text-[#ff6b72] cursor-pointer"
                        title="手动移除"
                      >
                        <UserMinus className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 4: Attach or Replace Screenshot on Existing Session */}
      {shotTargetSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => {
            setShotTargetSession(null);
            setReplaceTargetShot(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-xl bg-[#16131a] border border-[#4a3a25] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <h3 className="text-sm font-bold text-[#f1d596]">
                {replaceTargetShot
                  ? `更新替代截图（${replaceTargetShot.squad || "原图"}）`
                  : `补传截图 · ${shotTargetSession.title}`}
              </h3>
              <button
                onClick={() => {
                  setShotTargetSession(null);
                  setReplaceTargetShot(null);
                }}
                className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              {replaceTargetShot && (
                <div className="rounded-lg bg-[#110e14] border border-[#352b20] p-2.5 text-[11px] text-[#b4a690]">
                  选择新图片后会<strong className="text-[#f1d596]">直接替换原留档图</strong>，并记入变动记录。
                </div>
              )}
              {!replaceTargetShot && (
                <div>
                  <label className="block text-[#a89a84] mb-1">截图类型</label>
                  <div className="inline-flex rounded-lg bg-[#100d13] border border-[#2f251b] p-0.5 w-full">
                    <button
                      type="button"
                      onClick={() => {
                        setShotKind("roster");
                        if (shotSquadLabel === "VIP榜") setShotSquadLabel("补录截图");
                      }}
                      className={`flex-1 min-h-[32px] py-1 rounded-md font-medium transition cursor-pointer ${
                        shotKind === "roster" ? "bg-[#2a2118] text-[#f1d596]" : "text-[#8e806b]"
                      }`}
                    >
                      团队名单截图
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShotKind("vip");
                        if (!shotSquadLabel || shotSquadLabel === "补录截图") setShotSquadLabel("VIP榜");
                      }}
                      className={`flex-1 min-h-[32px] py-1 rounded-md font-medium transition cursor-pointer ${
                        shotKind === "vip" ? "bg-[#2a2118] text-[#f5cd73]" : "text-[#8e806b]"
                      }`}
                    >
                      ★ 战后 VIP 榜截图
                    </button>
                  </div>
                </div>
              )}
              <div>
                <label className="block text-[#a89a84] mb-1">截图分组名称</label>
                <input
                  value={shotSquadLabel}
                  onChange={(e) => setShotSquadLabel(e.target.value)}
                  placeholder="如 一团 / 二团 / 补录截图"
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
              <div>
                <label className="block text-[#a89a84] mb-1">备注（选填）</label>
                <input
                  value={shotNote}
                  onChange={(e) => setShotNote(e.target.value)}
                  placeholder={replaceTargetShot ? "如：人齐后重新截取替代" : "如：补充三团留档"}
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
              <label className="inline-flex items-center gap-1.5 text-[#a89a84] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCropUpload}
                  onChange={(e) => setAutoCropUpload(e.target.checked)}
                />
                自动 WebP 压缩（16:9 游戏全屏自动只裁名单区）
              </label>
              <div>
                <input
                  ref={shotFileInputRef}
                  type="file"
                  accept="image/*"
                  multiple={!replaceTargetShot}
                  className="hidden"
                  onChange={(e) => handleAttachShotToSession(e.target.files)}
                />
                <button
                  onClick={() => shotFileInputRef.current?.click()}
                  disabled={busy}
                  className="w-full flex items-center justify-center gap-2 py-5 rounded-lg border border-dashed border-[#4d3d27] bg-[#110e14] hover:bg-[#1a1620] text-[#e6dac6] font-medium cursor-pointer"
                >
                  <Upload className="w-4 h-4 text-[#dfba70]" />
                  {busy
                    ? "压缩上传中..."
                    : replaceTargetShot
                    ? "选择新截图并立即替换原图"
                    : "选择截图并立即补传"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 5: Rename / Merge / Collision-Split / OCR Typo Fix */}
      {renamePerson && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
          onClick={() => setRenamePersonId(null)}
        >
          <div
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl bg-[#16131a] border border-[#4a3a25] p-4 sm:p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <div>
                <h3 className="text-sm font-bold text-[#f1d596]">改名 / 合并：{renamePerson.name}</h3>
                <p className="text-[11px] text-[#8f816d] mt-0.5">
                  共 {renamePersonSessions.length} 场记录
                  {renamePerson.aliases.length > 0 ? ` · 曾用名：${renamePerson.aliases.join("、")}` : ""}
                </p>
              </div>
              <button onClick={() => setRenamePersonId(null)} className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div className="inline-flex rounded-lg bg-[#100d13] border border-[#2f251b] p-0.5 w-full">
                <button
                  onClick={() => setRenameMode("rename")}
                  className={`flex-1 min-h-[34px] py-1.5 rounded-md font-medium transition cursor-pointer ${
                    renameMode === "rename" ? "bg-[#2a2118] text-[#f1d596]" : "text-[#8e806b]"
                  }`}
                >
                  改名为新名字
                </button>
                <button
                  onClick={() => setRenameMode("merge")}
                  className={`flex-1 min-h-[34px] py-1.5 rounded-md font-medium transition cursor-pointer ${
                    renameMode === "merge" ? "bg-[#2a2118] text-[#f1d596]" : "text-[#8e806b]"
                  }`}
                >
                  合并到已有成员
                </button>
              </div>

              {renameMode === "rename" ? (
                <div>
                  <label className="block text-[#a89a84] mb-1">新名称</label>
                  <input
                    value={renameNewName}
                    onChange={(e) => setRenameNewName(e.target.value)}
                    placeholder="输入改名后的新角色名或正确字形"
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                  />
                  <p className="mt-1.5 text-[11px] text-[#80725f] leading-relaxed">
                    普通改名后「{renamePerson.name}」仅保留在曾用名中；若日后有其他人改名叫「{renamePerson.name}」，系统会自动为其新建独立档案，绝不串账。
                  </p>
                </div>
              ) : (
                <div>
                  <label className="block text-[#a89a84] mb-1">合并到目标成员</label>
                  <select
                    value={mergeTargetPid}
                    onChange={(e) => setMergeTargetPid(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                  >
                    <option value="">-- 请选择目标成员 --</option>
                    {(store?.people || [])
                      .filter((p) => p.id !== renamePerson.id)
                      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.aliases.length > 0 ? `（曾用名: ${p.aliases.join("/")}）` : ""}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {!enableSplit && (
                <label className="flex items-start gap-2 rounded-lg border border-[#33291e] bg-[#120f15] px-3 py-2 text-[11px] text-[#c4b49c] cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={saveOcrFix}
                    onChange={(e) => setSaveOcrFix(e.target.checked)}
                  />
                  <span>
                    这是生僻字 OCR 识别错字（如「欠欠→仌仌」）：不留曾用名，并记住纠错规则供下次自动考勤修正
                  </span>
                </label>
              )}

              {renamePersonSessions.length > 1 && (
                <div className="rounded-lg border border-[#382d20] bg-[#110e14] p-3 space-y-2.5">
                  <label className="flex items-center gap-2 font-medium text-[#e2d3ba] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enableSplit}
                      onChange={(e) => {
                        setEnableSplit(e.target.checked);
                        if (e.target.checked) setSaveOcrFix(false);
                      }}
                    />
                    旧名字已被新人重名使用？仅迁移指定场次（拆分保留给新人）
                  </label>

                  {enableSplit && (
                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#a89a84]">
                        <span>快速按日期选中：</span>
                        <input
                          type="date"
                          value={splitCutoffDate}
                          onChange={(e) => applySplitCutoff(e.target.value)}
                          className="px-2 py-0.5 rounded bg-[#18141d] border border-[#382d20] text-[#eee4d2]"
                        />
                        <span>及之前的场次</span>
                      </div>

                      <div className="max-h-40 overflow-y-auto divide-y divide-[#251e18] rounded-md border border-[#342a1f] bg-[#16131a]">
                        {renamePersonSessions.map((s) => {
                          const checked = splitSelectedSids.has(s.id);
                          return (
                            <label
                              key={s.id}
                              className="flex items-center justify-between px-2.5 py-2 hover:bg-[#1e1a24] cursor-pointer"
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    setSplitSelectedSids((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(s.id)) next.delete(s.id);
                                      else next.add(s.id);
                                      return next;
                                    });
                                  }}
                                />
                                <span className="truncate text-[#e6dac6]">{s.title}</span>
                              </span>
                              <span className="font-mono text-[11px] text-[#80725f] shrink-0 ml-2">
                                {formatShortDate(s.started_at)}
                              </span>
                            </label>
                          );
                        })}
                      </div>

                      <div className="text-[11px] text-[#f1d596] bg-[#282016] border border-[#4c3b23] rounded px-2.5 py-1.5">
                        将迁出 <strong>{splitSelectedSids.size}</strong> 场给目标成员，保留其余{" "}
                        <strong>{renamePersonSessions.length - splitSelectedSids.size}</strong> 场给现任「
                        {renamePerson.name}」
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-[#a89a84] mb-1">备注（选填）</label>
                <input
                  value={renameNote}
                  onChange={(e) => setRenameNote(e.target.value)}
                  placeholder="如：角色改名 / 同名新人拆分"
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setRenamePersonId(null)}
                className="min-h-[38px] px-3.5 py-1.5 text-xs rounded-lg border border-[#382d20] text-[#a89a84] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSubmitRenameOrMerge}
                disabled={busy}
                className="inline-flex items-center gap-1 min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108] cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                {busy ? "处理中..." : "确认执行"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 6: Merge Session into Another Session */}
      {mergeSourceSession && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setMergeSourceSession(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-[#16131a] border border-[#4a3a25] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#2b2219]">
              <h3 className="text-sm font-bold text-[#f1d596]">合并场次</h3>
              <button onClick={() => setMergeSourceSession(null)} className="p-1 text-[#8e806b] hover:text-[#eee4d2] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              <div className="rounded-lg bg-[#110e14] border border-[#32281d] p-2.5 text-[#c7b8a0] leading-relaxed">
                将「<strong className="text-[#f1d596]">{mergeSourceSession.title}</strong>」（{mergeSourceSession.entries.length} 人，
                {mergeSourceSession.shots.length} 张图）的名单、VIP 与截图全部并入目标场次；本场次会自动移入回收站留底。
              </div>
              <div>
                <label className="block text-[#a89a84] mb-1">并入到目标场次</label>
                <select
                  value={mergeTargetSessionId}
                  onChange={(e) => setMergeTargetSessionId(e.target.value)}
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                >
                  {activeSessionsAll
                    .filter((x) => x.id !== mergeSourceSession.id)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.title}（{formatShortDate(x.started_at)} · {x.entries.length}人）
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-[#a89a84] mb-1">备注（选填）</label>
                <input
                  value={mergeSessionNote}
                  onChange={(e) => setMergeSessionNote(e.target.value)}
                  placeholder="如：误点开启新场次合并"
                  className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-xs rounded-lg bg-[#0f0d12] border border-[#382d20] text-[#eee4d2]"
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setMergeSourceSession(null)}
                className="min-h-[38px] px-3.5 py-1.5 text-xs rounded-lg border border-[#382d20] text-[#a89a84] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleMergeSessionsSubmit}
                disabled={busy}
                className="min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-b from-[#d8b060] to-[#b58938] text-[#171108] cursor-pointer"
              >
                {busy ? "合并中..." : "确认合并"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile-Friendly Zoomable Lightbox (Clean Red Box, ZERO text on border!) */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/92 p-3 sm:p-5"
          onClick={() => setLightbox(null)}
        >
          <div
            className="flex items-center justify-between gap-2 pb-2.5 max-w-5xl w-full mx-auto shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-xs text-[#cbbba2] font-mono truncate">{lightbox.caption}</div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setLightboxZoomed((z) => !z)}
                className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-lg bg-[#1d1822] border border-[#463724] text-xs text-[#f1d596] cursor-pointer"
              >
                {lightboxZoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
                {lightboxZoomed ? "还原" : "放大"}
              </button>
              <button
                onClick={() => setLightbox(null)}
                className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-[#1d1822] border border-[#463724] text-[#eee4d2] cursor-pointer"
                aria-label="关闭"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 overflow-auto touch-pan-x touch-pan-y flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={lightboxZoomed ? "p-2" : "max-w-5xl w-full flex justify-center"}>
              <AnnotatedShotImage
                url={lightbox.url}
                alt={lightbox.caption}
                box={lightbox.highlightBox}
                zoomed={lightboxZoomed}
                onClick={() => setLightboxZoomed((z) => !z)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed left-4 right-4 sm:left-auto sm:right-5 bottom-5 z-50 rounded-lg bg-[#221a12] border border-[#c8a258] text-[#f4d48e] px-4 py-2.5 text-xs text-center sm:text-left shadow-xl">
          ✦ {toast}
        </div>
      )}
    </div>
  );
}
