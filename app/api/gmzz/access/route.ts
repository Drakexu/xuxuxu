import { NextRequest, NextResponse } from "next/server";
import {
  computeAccessToken,
  GMZZ_ACCESS_COOKIE,
  GMZZ_ACCESS_MAX_AGE,
  verifyAccessPassword,
  verifyViewerRequest,
} from "../auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return NextResponse.json(
    { unlocked: verifyViewerRequest(req) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const password = String(body?.password || "");
    if (!verifyAccessPassword(password)) {
      return NextResponse.json({ ok: false, error: "访问口令错误" }, { status: 403 });
    }

    const isHttps =
      req.headers.get("x-forwarded-proto") === "https" || req.nextUrl.protocol === "https:";
    const res = NextResponse.json({ ok: true });
    res.cookies.set(GMZZ_ACCESS_COOKIE, computeAccessToken(), {
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/",
      maxAge: GMZZ_ACCESS_MAX_AGE,
    });
    return res;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(GMZZ_ACCESS_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return res;
}
