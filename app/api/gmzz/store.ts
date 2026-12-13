import crypto from "crypto";

export const OSS_BUCKET = process.env.GMZZ_OSS_BUCKET || "weekly-kit-cdn";
export const OSS_ENDPOINT = (process.env.GMZZ_OSS_ENDPOINT || "oss-cn-hangzhou.aliyuncs.com")
  .replace(/^https?:\/\//, "")
  .replace(/\/+$/, "");
export const OSS_PUBLIC_BASE = `https://${OSS_BUCKET}.${OSS_ENDPOINT}`;
export const RECORDS_KEY = "gmzz/records.json";

export interface PersonProfile {
  id: string;
  name: string;
  aliases: string[];
  created_at: string;
  updated_at: string;
}

export interface SessionEntry {
  person_id: string;
  name_at_time: string;
  source: "ocr" | "manual";
  /** Earned +1 bonus point on the post-battle VIP leaderboard */
  vip?: boolean;
}

export interface AttendanceShot {
  id: string;
  squad?: string;
  /** "roster" (default team roster) or "vip" (post-battle VIP leaderboard) */
  kind?: "roster" | "vip";
  captured_at: string;
  image_url: string;
  names: string[];
  /** Normalized [x, y, w, h] in 0..1 relative to the cropped shot image, keyed by name_at_time */
  boxes?: Record<string, [number, number, number, number]>;
}

export interface AuditLogItem {
  id: string;
  at: string;
  type:
    | "add_member"
    | "remove_member"
    | "toggle_vip"
    | "create_session"
    | "add_shot"
    | "replace_shot"
    | "delete_shot"
    | "rename_person"
    | "merge_person"
    | "split_person"
    | "edit_session"
    | "merge_sessions"
    | "trash_session"
    | "restore_session";
  session_id?: string;
  session_title?: string;
  person_id?: string;
  person_name?: string;
  summary: string;
  note?: string;
}

export interface AttendanceSession {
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

export interface AttendanceStore {
  schema_version: number;
  updated_at: string;
  people: PersonProfile[];
  sessions: AttendanceSession[];
  logs: AuditLogItem[];
  /** Optional rare-character OCR typo map (e.g. {"欠欠": "仌仌"}), only populated when admin marks an OCR typo */
  ocr_fixes?: Record<string, string>;
}

export function genId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
}

export function dedupeStrings(items: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const s = String(raw || "").trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function emptyStore(): AttendanceStore {
  return {
    schema_version: 2,
    updated_at: new Date().toISOString(),
    people: [],
    sessions: [],
    logs: [],
    ocr_fixes: {},
  };
}

/**
 * Resolve or create a PersonProfile STRICTLY by current active `name`
 * (NEVER matching historical `aliases`, so a new player reusing someone's
 * old name automatically gets a separate PersonProfile with zero collision).
 */
export function resolveOrCreatePerson(store: AttendanceStore, rawName: string, nowIso: string): PersonProfile {
  const name = rawName.trim();
  const existing = store.people.find((p) => p.name === name);
  if (existing) return existing;
  const created: PersonProfile = {
    id: genId("p"),
    name,
    aliases: [],
    created_at: nowIso,
    updated_at: nowIso,
  };
  store.people.push(created);
  return created;
}

/**
 * Normalize v1 or v2 store into a clean, consistent v2 store.
 * - Migrates legacy `members: string[]` sessions into `entries: SessionEntry[]` bound to `people[].id`.
 * - Deduplicates entries by `person_id` and syncs `sess.members` to current display names.
 */
export function normalizeStore(raw: unknown): AttendanceStore {
  if (!raw || typeof raw !== "object") return emptyStore();
  const obj = raw as Partial<AttendanceStore>;
  const nowIso = new Date().toISOString();

  const cleanFixes: Record<string, string> = {};
  if (obj.ocr_fixes && typeof obj.ocr_fixes === "object") {
    for (const [k, v] of Object.entries(obj.ocr_fixes)) {
      const k2 = String(k || "").trim();
      const v2 = String(v || "").trim();
      if (k2 && v2 && k2 !== v2) cleanFixes[k2] = v2;
    }
  }

  const store: AttendanceStore = {
    schema_version: 2,
    updated_at: typeof obj.updated_at === "string" && obj.updated_at ? obj.updated_at : nowIso,
    people: Array.isArray(obj.people)
      ? obj.people
          .filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && p.name.trim())
          .map((p) => ({
            id: p.id,
            name: p.name.trim(),
            aliases: dedupeStrings(Array.isArray(p.aliases) ? p.aliases : []).filter((a) => a !== p.name.trim()),
            created_at: p.created_at || nowIso,
            updated_at: p.updated_at || nowIso,
          }))
      : [],
    sessions: [],
    logs: Array.isArray(obj.logs) ? obj.logs.slice(0, 500) : [],
    ocr_fixes: cleanFixes,
  };

  const peopleById = () => new Map(store.people.map((p) => [p.id, p]));

  const rawSessions = Array.isArray(obj.sessions) ? obj.sessions : [];
  for (const s of rawSessions) {
    if (!s || typeof s.id !== "string") continue;
    const entries: SessionEntry[] = [];
    const seenPid = new Set<string>();
    const mapNow = peopleById();

    if (Array.isArray(s.entries) && s.entries.length > 0) {
      for (const e of s.entries) {
        if (!e || typeof e.person_id !== "string") continue;
        let pid = e.person_id;
        if (!mapNow.has(pid)) {
          const fallbackName = String(e.name_at_time || "").trim();
          if (!fallbackName) continue;
          const p = resolveOrCreatePerson(store, fallbackName, s.started_at || nowIso);
          mapNow.set(p.id, p);
          pid = p.id;
        }
        if (seenPid.has(pid)) continue;
        seenPid.add(pid);
        entries.push({
          person_id: pid,
          name_at_time: String(e.name_at_time || mapNow.get(pid)?.name || "").trim(),
          source: e.source === "manual" ? "manual" : "ocr",
          ...(e.vip ? { vip: true } : {}),
        });
      }
    } else if (Array.isArray(s.members)) {
      for (const m of s.members) {
        const clean = String(m || "").trim();
        if (!clean) continue;
        const p = resolveOrCreatePerson(store, clean, s.started_at || nowIso);
        mapNow.set(p.id, p);
        if (seenPid.has(p.id)) continue;
        seenPid.add(p.id);
        entries.push({
          person_id: p.id,
          name_at_time: clean,
          source: "ocr",
        });
      }
    }

    const syncedMembers = entries
      .map((e) => mapNow.get(e.person_id)?.name || e.name_at_time)
      .filter(Boolean);

    store.sessions.push({
      id: s.id,
      title: String(s.title || "团队考勤").trim(),
      tag: String(s.tag || "").trim(),
      started_at: String(s.started_at || nowIso),
      updated_at: String(s.updated_at || s.started_at || nowIso),
      members: syncedMembers,
      entries,
      shots: Array.isArray(s.shots)
        ? s.shots.map((sh) => {
            const cleanBoxes: Record<string, [number, number, number, number]> = {};
            if (sh.boxes && typeof sh.boxes === "object") {
              for (const [k, v] of Object.entries(sh.boxes)) {
                if (
                  Array.isArray(v) &&
                  v.length === 4 &&
                  v.every((n) => typeof n === "number" && Number.isFinite(n))
                ) {
                  cleanBoxes[k] = [v[0], v[1], v[2], v[3]];
                }
              }
            }
            return {
              id: String(sh.id || genId("shot")),
              squad: sh.squad ? String(sh.squad) : undefined,
              ...(sh.kind === "vip" ? { kind: "vip" as const } : {}),
              captured_at: String(sh.captured_at || s.started_at || nowIso),
              image_url: String(sh.image_url || ""),
              names: Array.isArray(sh.names) ? dedupeStrings(sh.names) : [],
              ...(Object.keys(cleanBoxes).length > 0 ? { boxes: cleanBoxes } : {}),
            };
          })
        : [],
      note: typeof s.note === "string" && s.note.trim() ? s.note.trim() : undefined,
      ...(typeof s.deleted_at === "string" && s.deleted_at.trim() ? { deleted_at: s.deleted_at.trim() } : {}),
      ...(typeof s.deleted_note === "string" && s.deleted_note.trim()
        ? { deleted_note: s.deleted_note.trim() }
        : {}),
    });
  }

  return store;
}

export function syncSessionMembers(store: AttendanceStore, sess: AttendanceSession): void {
  const byId = new Map(store.people.map((p) => [p.id, p]));
  const deduped: SessionEntry[] = [];
  const seen = new Set<string>();
  for (const e of sess.entries) {
    if (seen.has(e.person_id)) continue;
    seen.add(e.person_id);
    deduped.push(e);
  }
  sess.entries = deduped;
  sess.members = deduped
    .map((e) => byId.get(e.person_id)?.name || e.name_at_time)
    .filter(Boolean);
}

export function appendLog(store: AttendanceStore, item: Omit<AuditLogItem, "id" | "at">, nowIso: string): void {
  store.logs.unshift({
    id: genId("log"),
    at: nowIso,
    ...item,
  });
  if (store.logs.length > 500) {
    store.logs = store.logs.slice(0, 500);
  }
}

export async function fetchStoreFromOss(): Promise<AttendanceStore> {
  const url = `${OSS_PUBLIC_BASE}/${RECORDS_KEY}?t=${Date.now()}`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (res.status === 404) return emptyStore();
    if (!res.ok) throw new Error(`OSS HTTP ${res.status}`);
    const data = await res.json();
    return normalizeStore(data);
  } catch {
    return emptyStore();
  }
}

export async function putBytesToOss(
  objectKey: string,
  body: Buffer | string,
  contentType: string,
  cacheControl: string
): Promise<string> {
  const akId = process.env.GMZZ_OSS_AK_ID || "";
  const akSec = process.env.GMZZ_OSS_AK_SECRET || "";
  if (!akId || !akSec) {
    throw new Error("未配置服务端 GMZZ_OSS_AK_ID / GMZZ_OSS_AK_SECRET，请在环境变量中设置");
  }
  const dateStr = new Date().toUTCString();
  const canonicalResource = `/${OSS_BUCKET}/${objectKey}`;
  const stringToSign = `PUT\n\n${contentType}\n${dateStr}\n${canonicalResource}`;
  const sig = crypto.createHmac("sha1", akSec).update(stringToSign, "utf8").digest("base64");

  const res = await fetch(`${OSS_PUBLIC_BASE}/${objectKey}`, {
    method: "PUT",
    headers: {
      Date: dateStr,
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      Authorization: `OSS ${akId}:${sig}`,
    },
    body: typeof body === "string" ? body : new Uint8Array(body),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`写入 OSS 失败: HTTP ${res.status} ${txt.slice(0, 120)}`);
  }
  return `${OSS_PUBLIC_BASE}/${objectKey}`;
}

export async function putStoreToOss(store: AttendanceStore): Promise<void> {
  // Sync all session.members before saving
  for (const s of store.sessions) {
    syncSessionMembers(store, s);
  }
  const body = JSON.stringify(store, null, 2) + "\n";
  await putBytesToOss(
    RECORDS_KEY,
    body,
    "application/json; charset=utf-8",
    "no-cache, no-store, must-revalidate"
  );
}
