import { cookies } from "next/headers";
import { GMZZ_ACCESS_COOKIE, verifyAccessCookieValue } from "./api/gmzz/auth";
import HomeTerminal from "./HomeTerminal";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const unlocked = verifyAccessCookieValue(cookieStore.get(GMZZ_ACCESS_COOKIE)?.value);
  return <HomeTerminal initialGmzzUnlocked={unlocked} />;
}
