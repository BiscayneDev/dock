"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DesktopRailPnlMeter, useShellPnlState } from "@/components/ShellPnlPill";

// ── Six primary surfaces ──────────────────────────────────────────────────────
// Inbox, Work, and Chief are the daily surfaces; Agents, Knowledge, and Settings hold the rest.
// Legacy pages (/dashboard, /tasks, /treasury, …) stay live as redirects and deep links —
// nothing a user bookmarked is allowed to 404.

const SURFACES = [
  { href: "/inbox", label: "Inbox" },
  { href: "/work", label: "Work" },
  { href: "/assistant", label: "Chief" },
  { href: "/agents", label: "Agents" },
  { href: "/knowledge", label: "Knowledge" },
  { href: "/settings", label: "Settings" },
] as const;

type SurfaceHref = (typeof SURFACES)[number]["href"];

// Legacy pages each surface absorbed. Checked BEFORE primary surface prefixes so
// specific routes like /agents/skills highlight Knowledge rather than Agents.
const LEGACY_PREFIXES: Record<SurfaceHref, string[]> = {
  "/inbox": ["/alerts", "/activity"],
  "/work": ["/dashboard", "/tasks", "/projects", "/calendar", "/company"],
  "/assistant": ["/chat", "/conversations", "/messages"],
  "/agents": [],
  "/knowledge": ["/memory", "/skills", "/agents/skills", "/docs", "/intel"],
  "/settings": ["/costs", "/treasury", "/schedules", "/shipwright"],
};

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function resolveActiveSurface(pathname: string): SurfaceHref | null {
  for (const { href } of SURFACES) {
    if (LEGACY_PREFIXES[href].some((p) => matchesPrefix(pathname, p))) {
      return href;
    }
  }
  for (const { href } of SURFACES) {
    if (matchesPrefix(pathname, href)) {
      return href;
    }
  }
  return null;
}

export function Sidebar() {
  const pathname = usePathname();
  const [wallet, setWallet] = useState<string | null>(null);
  const { state: pnlState } = useShellPnlState();

  useEffect(() => {
    fetch("/api/settings/status")
      .then((r) => r.json())
      .then((d: unknown) => {
        if (Array.isArray(d)) {
          const pb = d.find((item) => item && typeof item === "object" && (item as { id?: string }).id === "paybox") as
            | { walletAddress?: string | null }
            | undefined;
          if (pb?.walletAddress) setWallet(pb.walletAddress);
        } else if (d && typeof d === "object" && "payboxWallet" in d) {
          const w = (d as { payboxWallet?: string }).payboxWallet;
          if (w) setWallet(w);
        }
      })
      .catch(() => null);
  }, []);

  const activeSurface = resolveActiveSurface(pathname);
  const isActive = (href: SurfaceHref) => activeSurface === href;

  return (
    <>
      {/* Desktop rail */}
      <aside
        className="dock-rail hidden shrink-0 flex-col border-r px-3.5 py-5 md:flex"
        style={{
          width: "13rem",
          minHeight: "100vh",
        }}
      >
        <Link
          href="/work"
          className="dock-wordmark mb-5 rounded-lg px-2 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
        >
          <span aria-hidden="true" />
          Dock
        </Link>
        <Link
          href="/onboarding?mode=venture"
          className="mb-4 flex items-center rounded-[8px] border px-3 py-2 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          + New venture
        </Link>
        <nav aria-label="Workspace" className="flex flex-1 flex-col gap-1">
          <p
            className="px-2.5 pb-1.5 pt-3 font-mono text-[10px] uppercase tracking-[0.14em]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Surfaces
          </p>
          {SURFACES.map(({ href, label }) => (
            <RailItem
              key={href}
              href={href}
              label={label}
              active={isActive(href)}
              badgeCount={href === "/inbox" ? pnlState.pendingDecisionsCount : 0}
            />
          ))}
        </nav>

        {/* Footer: glanceable P&L + spend cap + wallet + shortcut hint */}
        <div className="mt-auto border-t pt-3" style={{ borderColor: "var(--dock-line)" }}>
          <DesktopRailPnlMeter />
          {wallet ? (
            <div className="px-2.5">
              <p className="flex items-center gap-1.5 font-mono text-[10.5px]" style={{ color: "var(--dock-ink-2)" }}>
                <span aria-hidden="true" className="h-[5px] w-[5px] rounded-full bg-[var(--dock-ready)]" />
                <span className="sr-only">Wallet connected: </span>
                {wallet.length > 12 ? `${wallet.slice(0, 5)}…${wallet.slice(-4)}` : wallet}
              </p>
            </div>
          ) : null}
          <p className="mt-2 px-2.5 font-mono text-[10px]" style={{ color: "var(--dock-ink-2)" }}>
            ⌘K commands · ⌘J chief
          </p>
          <button
            type="button"
            onClick={async () => {
              const { createBrowserClient } = await import("@supabase/ssr");
              const supabase = createBrowserClient(
                process.env.NEXT_PUBLIC_SUPABASE_URL!,
                process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
              );
              await supabase.auth.signOut();
              window.location.href = "/login";
            }}
            className="mt-2 w-full rounded-[8px] px-2.5 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Sign out
          </button>
        </div>
      </aside>

      {/* Mobile bottom nav — all 6 primary surfaces in 390px with >= 44px touch targets */}
      <nav
        aria-label="Workspace"
        className="dock-rail fixed bottom-0 left-0 right-0 z-40 flex items-stretch border-t px-2 md:hidden"
        style={{
          borderColor: "var(--dock-line)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {SURFACES.map(({ href, label }) => {
          const active = isActive(href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "location" : undefined}
              className="relative flex min-h-[44px] min-w-0 flex-1 items-center justify-center px-1 text-[10.5px] font-medium tracking-[-0.01em] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65"
              style={{
                color: active ? "var(--dock-ink)" : "var(--dock-ink-2)",
              }}
            >
              {active ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-1.5 top-0 h-[2px]"
                  style={{ backgroundColor: "var(--dock-ink)" }}
                />
              ) : null}
              <span>{label}</span>
              {href === "/inbox" && pnlState.pendingDecisionsCount > 0 ? (
                <span
                  className="ml-1 font-mono text-[9.5px] tabular-nums"
                  style={{ color: "var(--dock-ink)" }}
                >
                  {pnlState.pendingDecisionsCount}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>
    </>
  );
}

function RailItem({
  href,
  label,
  active,
  badgeCount = 0,
}: {
  href: string;
  label: string;
  active: boolean;
  badgeCount?: number;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "location" : undefined}
      className={`flex items-center justify-between rounded-lg px-2.5 py-[7px] text-[13px] transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 ${
        active ? "font-medium" : ""
      }`}
      style={{
        backgroundColor: active ? "var(--dock-selection)" : undefined,
        color: active ? "var(--dock-ink)" : "var(--dock-ink-2)",
      }}
    >
      <span>{label}</span>
      {badgeCount > 0 ? (
        <span
          className="rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums"
          style={{
            borderColor: "var(--dock-line-2)",
            color: "var(--dock-ink)",
          }}
        >
          {badgeCount}
        </span>
      ) : active ? (
        <span
          aria-hidden="true"
          className="h-[5px] w-[5px] shrink-0 rounded-full"
          style={{ backgroundColor: "var(--dock-ready)" }}
        />
      ) : null}
    </Link>
  );
}
