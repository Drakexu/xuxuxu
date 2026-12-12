"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";

export default function HomeTerminal({ initialGmzzUnlocked }: { initialGmzzUnlocked: boolean }) {
  const router = useRouter();
  const [unlocked, setUnlocked] = useState(initialGmzzUnlocked);
  const [askPass, setAskPass] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const handleEntryClick = () => {
    if (unlocked) {
      router.push("/gmzz");
      return;
    }
    setAskPass((v) => !v);
    setErr("");
    setPassword("");
  };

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
      setUnlocked(true);
      router.push("/gmzz");
      router.refresh();
    } catch {
      setErr("error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#080808] text-zinc-100 flex items-center justify-center px-6 selection:bg-white/20">
      <div className="w-full max-w-[280px] space-y-9">
        <h1 className="font-mono text-xl font-medium tracking-tight text-zinc-100">
          xuxuxu.com<span className="text-zinc-500 animate-cursor">_</span>
        </h1>

        <div className="space-y-4">
          <button
            type="button"
            onClick={handleEntryClick}
            className="group inline-flex items-center gap-2 text-sm text-zinc-300 hover:text-white transition cursor-pointer"
          >
            <span className="font-mono text-zinc-600 group-hover:text-zinc-300 transition">&gt;</span>
            <span className="underline decoration-zinc-700 underline-offset-[6px] group-hover:decoration-zinc-200 tracking-wide transition">
              诡秘之主出勤记录
            </span>
          </button>

          {askPass && (
            <form onSubmit={handleSubmit} className="space-y-2 pl-4 max-w-[220px]">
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
          )}
        </div>
      </div>
    </main>
  );
}
