import crypto from "crypto";
import { NextRequest } from "next/server";

export const GMZZ_ACCESS_COOKIE = "gmzz_access";
export const GMZZ_ACCESS_MAX_AGE = 30 * 24 * 3600; // 30 days

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function getAccessPass(): string {
  return (process.env.GMZZ_ACCESS_PASS || "gmzz2026").trim();
}

export function getAdminPass(): string {
  return (process.env.GMZZ_ADMIN_PASS || "").trim();
}

export function computeAccessToken(): string {
  const secret = `${getAccessPass()}::${getAdminPass() || "gmzz_salt"}::xuxuxu_v1`;
  return crypto.createHmac("sha256", secret).update("gmzz_access_granted").digest("hex").slice(0, 40);
}

export function verifyAccessCookieValue(cookieVal: string | undefined | null): boolean {
  if (!cookieVal) return false;
  const expected = computeAccessToken();
  return safeEqual(cookieVal.trim(), expected);
}

export function verifyAccessPassword(input: string): boolean {
  const clean = input.trim();
  if (!clean) return false;
  const accessPass = getAccessPass();
  if (accessPass && safeEqual(clean, accessPass)) return true;
  const adminPass = getAdminPass();
  if (adminPass && safeEqual(clean, adminPass)) return true;
  return false;
}

export function verifyAdminHeader(req: NextRequest): boolean {
  const adminPass = getAdminPass();
  const provided = (req.headers.get("x-gmzz-admin") || "").trim();
  if (!adminPass || !provided) return false;
  return safeEqual(provided, adminPass);
}

export function verifyViewerRequest(req: NextRequest): boolean {
  if (verifyAdminHeader(req)) return true;
  const c = req.cookies.get(GMZZ_ACCESS_COOKIE)?.value;
  return verifyAccessCookieValue(c);
}
