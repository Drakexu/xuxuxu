import { NextRequest, NextResponse } from "next/server";
import { verifyAdminHeader, verifyViewerRequest } from "./auth";
import {
  appendLog,
  AttendanceSession,
  AttendanceShot,
  dedupeStrings,
  fetchStoreFromOss,
  genId,
  putStoreToOss,
  resolveOrCreatePerson,
  syncSessionMembers,
} from "./store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!verifyViewerRequest(req)) {
    return NextResponse.json({ locked: true, error: "需要输入访问口令" }, { status: 401 });
  }
  const store = await fetchStoreFromOss();
  return NextResponse.json(store, {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  try {
    if (!verifyAdminHeader(req)) {
      return NextResponse.json({ error: "管理口令不正确或未启用在线编辑" }, { status: 403 });
    }

    const payload = await req.json();
    const action = String(payload?.action || "");

    if (action === "verify_admin") {
      return NextResponse.json({ ok: true });
    }

    if (action === "get_sync_config") {
      const akId = process.env.GMZZ_OSS_AK_ID || "";
      const akSec = process.env.GMZZ_OSS_AK_SECRET || "";
      const bucket = process.env.GMZZ_OSS_BUCKET || "weekly-kit-cdn";
      const endpoint = (process.env.GMZZ_OSS_ENDPOINT || "oss-cn-hangzhou.aliyuncs.com")
        .replace(/^https?:\/\//, "")
        .replace(/\/+$/, "");
      if (!akId || !akSec) {
        return NextResponse.json({ error: "服务端未配置 OSS 同步密钥" }, { status: 500 });
      }
      return NextResponse.json({
        ok: true,
        config: {
          bucket,
          endpoint,
          access_key_id: akId,
          access_key_secret: akSec,
          dashboard_url: "https://www.xuxuxu.com/gmzz",
        },
      });
    }

    const store = await fetchStoreFromOss();
    const nowIso = new Date().toISOString();

    if (action === "create_session") {
      // Admin backfill: create a new session with optional uploaded shots + member names
      const title = String(payload.title || "").trim() || "手动补录考勤";
      const tag = String(payload.tag || "").trim() || "团本";
      const startedAt = String(payload.started_at || "").trim() || nowIso;
      const note = String(payload.note || "").trim();
      const rawMembers = Array.isArray(payload.members) ? dedupeStrings(payload.members) : [];
      const rawShots = Array.isArray(payload.shots) ? payload.shots : [];

      const sid = String(payload.id || "").trim() || `web_${nowIso.replace(/[-:T.Z]/g, "").slice(0, 14)}`;
      const entries = rawMembers.map((name) => {
        const p = resolveOrCreatePerson(store, name, startedAt);
        return {
          person_id: p.id,
          name_at_time: p.name,
          source: "manual" as const,
        };
      });

      const shots: AttendanceShot[] = rawShots
        .filter((sh: Record<string, unknown>) => sh && typeof sh.image_url === "string" && sh.image_url)
        .map((sh: Record<string, unknown>, idx: number) => ({
          id: String(sh.id || genId(`shot${idx + 1}`)),
          squad: sh.squad ? String(sh.squad).trim() : sh.kind === "vip" ? "VIP榜" : "补录截图",
          ...(sh.kind === "vip" ? { kind: "vip" as const } : {}),
          captured_at: String(sh.captured_at || startedAt),
          image_url: String(sh.image_url),
          names: Array.isArray(sh.names) ? dedupeStrings(sh.names as string[]) : [],
        }));

      const newSess: AttendanceSession = {
        id: sid,
        title,
        tag,
        started_at: startedAt,
        updated_at: nowIso,
        members: [],
        entries,
        shots,
        note: note || undefined,
      };
      syncSessionMembers(store, newSess);
      store.sessions.unshift(newSess);

      appendLog(
        store,
        {
          type: "create_session",
          session_id: newSess.id,
          session_title: newSess.title,
          summary: `补录新场次「${newSess.title}」（${newSess.entries.length} 人，${shots.length} 张截图）`,
          note: note || undefined,
        },
        nowIso
      );
    } else if (action === "update_session") {
      // Update session metadata (title / tag / started_at / note)
      const sid = String(payload.id || "");
      const s = store.sessions.find((x) => x.id === sid);
      if (!s) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });
      const oldTitle = s.title;
      if (typeof payload.title === "string" && payload.title.trim()) s.title = payload.title.trim();
      if (typeof payload.tag === "string") s.tag = payload.tag.trim();
      if (typeof payload.started_at === "string" && payload.started_at.trim()) s.started_at = payload.started_at.trim();
      if (typeof payload.note === "string") s.note = payload.note.trim() || undefined;
      s.updated_at = nowIso;

      appendLog(
        store,
        {
          type: "edit_session",
          session_id: s.id,
          session_title: s.title,
          summary: oldTitle !== s.title ? `修改场次「${oldTitle}」→「${s.title}」` : `更新场次「${s.title}」信息`,
          note: s.note,
        },
        nowIso
      );
    } else if (action === "adjust_session_member") {
      // Manual add (+) or remove (-) member on a session with mandatory/optional audit trail
      const sid = String(payload.session_id || "");
      const op = String(payload.op || "");
      const note = String(payload.note || "").trim();
      const s = store.sessions.find((x) => x.id === sid);
      if (!s) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });

      if (op === "add") {
        // Support adding one or multiple names/person_ids
        const targetPid = String(payload.person_id || "").trim();
        const rawNames = Array.isArray(payload.names)
          ? dedupeStrings(payload.names)
          : String(payload.name || "")
              .split(/[\n,，、]+/)
              .map((v) => v.trim())
              .filter(Boolean);

        const addedLabels: string[] = [];
        if (targetPid) {
          const p = store.people.find((x) => x.id === targetPid);
          if (!p) return NextResponse.json({ error: "未找到对应人员档案" }, { status: 404 });
          if (!s.entries.some((e) => e.person_id === p.id)) {
            s.entries.push({ person_id: p.id, name_at_time: p.name, source: "manual" });
            addedLabels.push(p.name);
            appendLog(
              store,
              {
                type: "add_member",
                session_id: s.id,
                session_title: s.title,
                person_id: p.id,
                person_name: p.name,
                summary: `手动补录【${p.name}】到「${s.title}」`,
                note: note || undefined,
              },
              nowIso
            );
          }
        } else {
          if (rawNames.length === 0) {
            return NextResponse.json({ error: "请输入要补录的成员名称" }, { status: 400 });
          }
          for (const nm of rawNames) {
            const p = resolveOrCreatePerson(store, nm, nowIso);
            if (!s.entries.some((e) => e.person_id === p.id)) {
              s.entries.push({ person_id: p.id, name_at_time: p.name, source: "manual" });
              addedLabels.push(p.name);
              appendLog(
                store,
                {
                  type: "add_member",
                  session_id: s.id,
                  session_title: s.title,
                  person_id: p.id,
                  person_name: p.name,
                  summary: `手动补录【${p.name}】到「${s.title}」`,
                  note: note || undefined,
                },
                nowIso
              );
            }
          }
        }
        if (addedLabels.length === 0) {
          return NextResponse.json({ error: "该成员已在当前场次名单中" }, { status: 400 });
        }
        syncSessionMembers(store, s);
        s.updated_at = nowIso;
      } else if (op === "remove") {
        const targetPid = String(payload.person_id || "").trim();
        if (!targetPid) return NextResponse.json({ error: "缺少 person_id" }, { status: 400 });
        const idx = s.entries.findIndex((e) => e.person_id === targetPid);
        if (idx === -1) return NextResponse.json({ error: "该成员不在当前场次中" }, { status: 404 });
        const removed = s.entries[idx];
        const p = store.people.find((x) => x.id === targetPid);
        const displayName = p?.name || removed.name_at_time;
        s.entries.splice(idx, 1);
        syncSessionMembers(store, s);
        s.updated_at = nowIso;

        appendLog(
          store,
          {
            type: "remove_member",
            session_id: s.id,
            session_title: s.title,
            person_id: targetPid,
            person_name: displayName,
            summary: `手动移除【${displayName}】（场次「${s.title}」）`,
            note: note || undefined,
          },
          nowIso
        );
      } else if (op === "set_vip") {
        const targetPid = String(payload.person_id || "").trim();
        const isVip = Boolean(payload.vip);
        if (!targetPid) return NextResponse.json({ error: "缺少 person_id" }, { status: 400 });
        const entry = s.entries.find((e) => e.person_id === targetPid);
        if (!entry) return NextResponse.json({ error: "该成员不在当前场次中" }, { status: 404 });
        const p = store.people.find((x) => x.id === targetPid);
        const displayName = p?.name || entry.name_at_time;
        if (isVip) entry.vip = true;
        else delete entry.vip;
        s.updated_at = nowIso;

        appendLog(
          store,
          {
            type: "toggle_vip",
            session_id: s.id,
            session_title: s.title,
            person_id: targetPid,
            person_name: displayName,
            summary: isVip
              ? `标记【${displayName}】本场 VIP 榜（+1 分 ·「${s.title}」）`
              : `取消【${displayName}】本场 VIP 标记（-1 分 ·「${s.title}」）`,
            note: note || undefined,
          },
          nowIso
        );
      } else {
        return NextResponse.json({ error: "无效操作 op，仅支持 add / remove / set_vip" }, { status: 400 });
      }
    } else if (action === "add_session_shot") {
      // Attach newly uploaded screenshot(s) to an existing session (roster or vip leaderboard)
      const sid = String(payload.session_id || "");
      const s = store.sessions.find((x) => x.id === sid);
      if (!s) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });
      const imageUrl = String(payload.image_url || "").trim();
      if (!imageUrl) return NextResponse.json({ error: "缺少截图地址" }, { status: 400 });
      const kind = payload.kind === "vip" ? ("vip" as const) : undefined;
      const squad = String(payload.squad || "").trim() || (kind === "vip" ? "VIP榜" : "补录截图");
      const note = String(payload.note || "").trim();
      const shot: AttendanceShot = {
        id: genId(kind === "vip" ? "vipshot" : "webshot"),
        squad,
        ...(kind ? { kind } : {}),
        captured_at: nowIso,
        image_url: imageUrl,
        names: [],
      };
      s.shots.push(shot);
      s.updated_at = nowIso;

      appendLog(
        store,
        {
          type: "add_shot",
          session_id: s.id,
          session_title: s.title,
          summary: kind === "vip" ? `为「${s.title}」补传 VIP 榜截图（${squad}）` : `为「${s.title}」补传留档截图（${squad}）`,
          note: note || undefined,
        },
        nowIso
      );
    } else if (action === "replace_session_shot") {
      // Replace an existing incomplete screenshot in-place with a newer, more complete upload
      const sid = String(payload.session_id || "");
      const shotId = String(payload.shot_id || "");
      const imageUrl = String(payload.image_url || "").trim();
      const note = String(payload.note || "").trim();
      const squadOverride = typeof payload.squad === "string" && payload.squad.trim() ? payload.squad.trim() : "";
      const s = store.sessions.find((x) => x.id === sid);
      if (!s) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });
      if (!imageUrl) return NextResponse.json({ error: "缺少新截图地址" }, { status: 400 });
      const sh = s.shots.find((x) => x.id === shotId);
      if (!sh) return NextResponse.json({ error: "未找到原截图" }, { status: 404 });
      sh.image_url = imageUrl;
      sh.captured_at = nowIso;
      if (squadOverride) sh.squad = squadOverride;
      // Clear stale boxes since pixel layout of manually replaced screenshot may differ
      delete sh.boxes;
      s.updated_at = nowIso;

      appendLog(
        store,
        {
          type: "replace_shot",
          session_id: s.id,
          session_title: s.title,
          summary: `更新替代了「${s.title}」的留档截图（${sh.squad || shotId}）`,
          note: note || undefined,
        },
        nowIso
      );
    } else if (action === "delete_session_shot") {
      const sid = String(payload.session_id || "");
      const shotId = String(payload.shot_id || "");
      const s = store.sessions.find((x) => x.id === sid);
      if (!s) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });
      const before = s.shots.length;
      s.shots = s.shots.filter((sh) => sh.id !== shotId);
      if (s.shots.length === before) return NextResponse.json({ error: "未找到对应截图" }, { status: 404 });
      s.updated_at = nowIso;
      appendLog(
        store,
        {
          type: "delete_shot",
          session_id: s.id,
          session_title: s.title,
          summary: `删除了「${s.title}」中的 1 张留档截图`,
        },
        nowIso
      );
    } else if (action === "delete_session" || action === "trash_session") {
      // Soft-delete ONLY: move entire session archive into Trash Bin, NEVER permanently delete!
      const sid = String(payload.id || "");
      const note = String(payload.note || "").trim();
      const target = store.sessions.find((x) => x.id === sid);
      if (!target) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });
      if (target.deleted_at) {
        return NextResponse.json({ error: "该场次已在回收站中" }, { status: 400 });
      }
      target.deleted_at = nowIso;
      if (note) target.deleted_note = note;
      target.updated_at = nowIso;
      appendLog(
        store,
        {
          type: "trash_session",
          session_id: target.id,
          session_title: target.title,
          summary: `移入回收站：「${target.title}」（保留完整 ${target.entries.length} 人档案与 ${target.shots.length} 张截图）`,
          note: note || undefined,
        },
        nowIso
      );
    } else if (action === "restore_session") {
      const sid = String(payload.id || "");
      const note = String(payload.note || "").trim();
      const target = store.sessions.find((x) => x.id === sid);
      if (!target) return NextResponse.json({ error: "未找到对应场次" }, { status: 404 });
      if (!target.deleted_at) {
        return NextResponse.json({ error: "该场次不在回收站中" }, { status: 400 });
      }
      delete target.deleted_at;
      delete target.deleted_note;
      target.updated_at = nowIso;
      appendLog(
        store,
        {
          type: "restore_session",
          session_id: target.id,
          session_title: target.title,
          summary: `从回收站恢复：「${target.title}」（${target.entries.length} 人）`,
          note: note || undefined,
        },
        nowIso
      );
    } else if (action === "merge_sessions") {
      // Merge source session (entries + VIP + shots) into target session; soft-trash source for safety!
      const sourceId = String(payload.source_id || "").trim();
      const targetId = String(payload.target_id || "").trim();
      const note = String(payload.note || "").trim();
      if (!sourceId || !targetId || sourceId === targetId) {
        return NextResponse.json({ error: "请选择两个不同的场次合并" }, { status: 400 });
      }
      const src = store.sessions.find((x) => x.id === sourceId && !x.deleted_at);
      const dst = store.sessions.find((x) => x.id === targetId && !x.deleted_at);
      if (!src || !dst) return NextResponse.json({ error: "未找到要合并的场次" }, { status: 404 });

      let addedMembers = 0;
      for (const e of src.entries || []) {
        const ex = dst.entries.find((d) => d.person_id === e.person_id);
        if (ex) {
          if (e.vip) ex.vip = true;
        } else {
          dst.entries.push({ ...e });
          addedMembers++;
        }
      }
      const existingShotUrls = new Set(dst.shots.map((sh) => sh.image_url));
      for (const sh of src.shots || []) {
        if (!existingShotUrls.has(sh.image_url)) {
          dst.shots.push({ ...sh });
          existingShotUrls.add(sh.image_url);
        }
      }
      syncSessionMembers(store, dst);
      dst.updated_at = nowIso;

      // Soft-move merged source to Trash so archive is never lost
      src.deleted_at = nowIso;
      src.deleted_note = `已合并至「${dst.title}」`;
      src.updated_at = nowIso;

      appendLog(
        store,
        {
          type: "merge_sessions",
          session_id: dst.id,
          session_title: dst.title,
          summary: `合并场次：将「${src.title}」并入「${dst.title}」（新增 +${addedMembers} 人，原场次已移入回收站）`,
          note: note || undefined,
        },
        nowIso
      );
    } else if (action === "rename_or_merge_person") {
      /**
       * Unified person rename / merge / collision-split handler!
       * Supports ALL 4 real-world MMO rename cases with zero corruption:
       *  1. Simple rename: person_id A -> new name B (not taken).
       *     - A.aliases gets old name; A.name becomes B.
       *     - If a NEW player later uses old name A, F9/add matches ONLY current `name`,
       *       so the new player automatically gets a brand new person_id!
       *  2. Merge into existing person: person_id A -> target_person_id B (all sessions).
       *     - All sessions pointing to A move to B (deduped), B.aliases absorbs A.name + A.aliases, A is deleted.
       *  3. Split-merge (old-name collision AFTER new player already used old name A!):
       *     - `session_ids` (subset of A's sessions) are migrated to target_person_id B (or a newly created person named `new_name`),
       *       while the UNSELECTED sessions stay on A (the new player currently using name A)!
       */
      const sourcePid = String(payload.person_id || "").trim();
      const targetPid = String(payload.target_person_id || "").trim();
      const newName = String(payload.new_name || "").trim();
      const note = String(payload.note || "").trim();
      const saveOcrFix = Boolean(payload.save_ocr_fix);
      const rawSessionIds = Array.isArray(payload.session_ids)
        ? (payload.session_ids as string[]).map((v) => String(v))
        : null;

      const src = store.people.find((p) => p.id === sourcePid);
      if (!src) return NextResponse.json({ error: "未找到原人员档案" }, { status: 404 });

      const srcAllSessionIds = store.sessions
        .filter((s) => s.entries.some((e) => e.person_id === src.id))
        .map((s) => s.id);

      // Determine whether this is a partial split (only a subset of src's sessions are moving)
      const selectedSet = rawSessionIds ? new Set(rawSessionIds) : new Set(srcAllSessionIds);
      const isPartialSplit =
        rawSessionIds !== null && srcAllSessionIds.some((sid) => !selectedSet.has(sid));

      if (selectedSet.size === 0 && isPartialSplit) {
        return NextResponse.json({ error: "请至少勾选 1 个需要迁移的场次" }, { status: 400 });
      }

      if (targetPid) {
        // Merge (full or split) into an EXISTING person
        if (targetPid === src.id) {
          return NextResponse.json({ error: "不能合并到自己" }, { status: 400 });
        }
        const dst = store.people.find((p) => p.id === targetPid);
        if (!dst) return NextResponse.json({ error: "未找到目标人员档案" }, { status: 404 });

        let movedCount = 0;
        for (const s of store.sessions) {
          if (!selectedSet.has(s.id)) continue;
          const idx = s.entries.findIndex((e) => e.person_id === src.id);
          if (idx === -1) continue;
          const entry = s.entries[idx];
          const existingDst = s.entries.find((e) => e.person_id === dst.id);
          if (existingDst) {
            // Preserve VIP bonus if either merged record earned VIP in this session
            if (entry.vip) existingDst.vip = true;
            s.entries.splice(idx, 1);
          } else {
            entry.person_id = dst.id;
          }
          syncSessionMembers(store, s);
          s.updated_at = nowIso;
          movedCount++;
        }

        dst.aliases = dedupeStrings([...dst.aliases, src.name, ...(isPartialSplit ? [] : src.aliases)]).filter(
          (a) => a !== dst.name
        );
        dst.updated_at = nowIso;

        if (!isPartialSplit) {
          if (saveOcrFix) {
            store.ocr_fixes = store.ocr_fixes || {};
            store.ocr_fixes[src.name] = dst.name;
          }
          store.people = store.people.filter((p) => p.id !== src.id);
          appendLog(
            store,
            {
              type: "merge_person",
              person_id: dst.id,
              person_name: dst.name,
              summary: `改名合并：将【${src.name}】的全部 ${movedCount} 场记录并入【${dst.name}】${saveOcrFix ? "（已记住 OCR 纠错）" : ""}`,
              note: note || undefined,
            },
            nowIso
          );
        } else {
          const remainCount = srcAllSessionIds.length - movedCount;
          appendLog(
            store,
            {
              type: "split_person",
              person_id: dst.id,
              person_name: dst.name,
              summary: `重名拆分：将【${src.name}】的 ${movedCount} 场记录并入【${dst.name}】，保留 ${remainCount} 场给现任【${src.name}】`,
              note: note || undefined,
            },
            nowIso
          );
        }
      } else {
        // Rename (full or split) to a NEW name
        if (!newName) {
          return NextResponse.json({ error: "请输入新名称或选择已有成员" }, { status: 400 });
        }
        if (newName === src.name) {
          return NextResponse.json({ error: "新名称不能与当前名称相同" }, { status: 400 });
        }
        const collision = store.people.find((p) => p.name === newName && p.id !== src.id);
        if (collision) {
          return NextResponse.json(
            {
              error: `已存在当前名为「${newName}」的成员档案，请在弹窗中直接选择“合并到已有成员：${newName}”`,
            },
            { status: 409 }
          );
        }

        if (!isPartialSplit) {
          const oldName = src.name;
          if (saveOcrFix) {
            // OCR typo correction: fix directly without leaving misleading alias, and remember OCR rule for future F9!
            store.ocr_fixes = store.ocr_fixes || {};
            store.ocr_fixes[oldName] = newName;
            // Also fix shot box key & entry name_at_time for clean red-box matching
            for (const s of store.sessions) {
              for (const e of s.entries) {
                if (e.person_id === src.id && e.name_at_time === oldName) e.name_at_time = newName;
              }
              for (const sh of s.shots || []) {
                if (sh.boxes && sh.boxes[oldName] && !sh.boxes[newName]) {
                  sh.boxes[newName] = sh.boxes[oldName];
                  delete sh.boxes[oldName];
                }
                if (Array.isArray(sh.names)) {
                  sh.names = dedupeStrings(sh.names.map((n) => (n === oldName ? newName : n)));
                }
              }
            }
          } else {
            src.aliases = dedupeStrings([...src.aliases, oldName]).filter((a) => a !== newName);
          }
          src.name = newName;
          src.updated_at = nowIso;
          for (const s of store.sessions) {
            if (s.entries.some((e) => e.person_id === src.id)) {
              syncSessionMembers(store, s);
              s.updated_at = nowIso;
            }
          }
          appendLog(
            store,
            {
              type: "rename_person",
              person_id: src.id,
              person_name: newName,
              summary: saveOcrFix
                ? `OCR 错字纠正：【${oldName}】→【${newName}】（后续自动考勤将自动纠正）`
                : `成员改名：【${oldName}】→【${newName}】（后续若新人使用「${oldName}」将自动独立建档）`,
              note: note || undefined,
            },
            nowIso
          );
        } else {
          // Split selected sessions out of src into a BRAND NEW person with `newName`
          const newPerson = {
            id: genId("p"),
            name: newName,
            aliases: [src.name],
            created_at: nowIso,
            updated_at: nowIso,
          };
          store.people.push(newPerson);

          let movedCount = 0;
          for (const s of store.sessions) {
            if (!selectedSet.has(s.id)) continue;
            const entry = s.entries.find((e) => e.person_id === src.id);
            if (!entry) continue;
            entry.person_id = newPerson.id;
            syncSessionMembers(store, s);
            s.updated_at = nowIso;
            movedCount++;
          }
          const remainCount = srcAllSessionIds.length - movedCount;
          appendLog(
            store,
            {
              type: "split_person",
              person_id: newPerson.id,
              person_name: newName,
              summary: `重名拆分：从【${src.name}】拆出 ${movedCount} 场记录新建【${newName}】，保留 ${remainCount} 场给现任【${src.name}】`,
              note: note || undefined,
            },
            nowIso
          );
        }
      }
    } else {
      return NextResponse.json({ error: `未知操作: ${action}` }, { status: 400 });
    }

    store.updated_at = nowIso;
    await putStoreToOss(store);
    return NextResponse.json({ ok: true, store });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
