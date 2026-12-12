import { NextRequest, NextResponse } from "next/server";
import { verifyAdminHeader } from "../auth";
import { genId, putBytesToOss } from "../store";

export const dynamic = "force-dynamic";

const MAX_BYTES = 8 * 1024 * 1024; // 8 MB

export async function POST(req: NextRequest) {
  try {
    if (!verifyAdminHeader(req)) {
      return NextResponse.json({ error: "管理口令不正确或未启用在线上传" }, { status: 403 });
    }

    const form = await req.formData();
    const file = form.get("file");
    const sessionId = String(form.get("session_id") || "backfill").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "backfill";
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "未收到图片文件" }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      return NextResponse.json({ error: "图片大小需在 8 MB 以内" }, { status: 400 });
    }

    const mime = file.type || "image/jpeg";
    const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
    const buf = Buffer.from(await file.arrayBuffer());
    const key = `gmzz/shots/${sessionId}/${genId("web")}.${ext}`;

    const imageUrl = await putBytesToOss(
      key,
      buf,
      mime,
      "public, max-age=31536000, immutable"
    );

    return NextResponse.json({ ok: true, image_url: imageUrl, key });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
