import type { Metadata } from "next";
import { cookies } from "next/headers";
import { GMZZ_ACCESS_COOKIE, verifyAccessCookieValue } from "../api/gmzz/auth";
import GmzzClient from "./GmzzClient";
import GmzzGate from "./GmzzGate";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "诡秘之主 · 团队考勤名册",
  description: "诡秘之主团队考勤统计、名单留档与红框定位核验",
};

export default async function GmzzPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(GMZZ_ACCESS_COOKIE)?.value;
  const unlocked = verifyAccessCookieValue(token);

  if (!unlocked) {
    return <GmzzGate />;
  }
  return <GmzzClient />;
}
