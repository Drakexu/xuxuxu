"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function GmzzGate() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = password.trim();
    if (!clean || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/gmzz/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: clean }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErr("denied");
        setPassword("");
        return;
      }
      router.refresh();
    } catch {
      setErr("error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#080808] text-zinc-100 flex items-center justify-center px-6 selection:bg-white/20">
      <div className="w-full max-w-[240px] space-y-6">
        <div className="flex items-center justify-between">
          <span className="text-sm text-zinc-200 tracking-wide">诡秘之主出勤记录</span>
          <Link href="/" className="font-mono text-xs text-zinc-600 hover:text-zinc-300 transition">
            ←
          </Link>
        </div>

        <form onSubmit={handleSubmit} className="space-y-2">
          <div className="flex items-center gap-2 border-b border-zinc-800 focus-within:border-zinc-400 pb-1 transition">
            <span className="font-mono text-xs text-zinc-600 shrink-0">key:</span>
            <input
              type="password"
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setErr("");
              }}
              disabled={busy}
              className="w-full bg-transparent font-mono text-base sm:text-xs text-zinc-100 focus:outline-none tracking-widest"
            />
            <button
              type="submit"
              disabled={busy}
              className="font-mono text-xs text-zinc-500 hover:text-white transition cursor-pointer shrink-0"
            >
              {busy ? "..." : "↵"}
            </button>
          </div>
          {err && <div className="font-mono text-xs text-red-400">{err}</div>}
        </form>
      </div>
    </main>
  );
}
