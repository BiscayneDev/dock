"use client";

import {useTinkerEnabled} from "./assistant/useTinkerEnabled";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { DesktopRailPnlMeter, useShellPnlState } from "@/components/ShellPnlPill";

import {
  House, Orbit, BookOpen, Bot, Inbox, Layers, LogOut, MessageSquarePlus,
  PanelLeftClose, PanelLeftOpen, Plus, Search, Settings,
} from "lucide-react";
import { openCommandPalette } from "@/components/CommandPalette";
import styles from "./Sidebar.module.css";

const CHIEF = { href: "/assistant", label: "Chief", icon: MessageSquarePlus } as const;
const SETTINGS = { href: "/settings", label: "Settings", icon: Settings } as const;
const TINKER = { href: "/artifacts", label: "Tinker", icon: Orbit } as const;
const SURFACES = [
  { href: "/home", label: "Home", icon: House },
  { href: "/inbox", label: "Inbox", icon: Inbox },
  { href: "/work", label: "Work", icon: Layers },
  CHIEF,
  TINKER,
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen },
  SETTINGS,
] as const;

type SurfaceHref = (typeof SURFACES)[number]["href"];

// Legacy pages each surface absorbed. Checked BEFORE primary surface prefixes so
// specific routes like /agents/skills highlight Knowledge rather than Agents.
const LEGACY_PREFIXES: Record<SurfaceHref, string[]> = {
  "/home": [],
  "/inbox": ["/alerts", "/activity"],
  "/work": ["/dashboard", "/tasks", "/projects", "/calendar", "/company"],
  "/assistant": ["/chat", "/conversations", "/messages"],
  "/agents": [],
  "/artifacts": [],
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

const SIDEBAR_KEY = "dock.sidebar.compact";

function useSidebar() {
  const [compact, setCompact] = useState(false);
  const [modifier, setModifier] = useState("");

  const toggle = useCallback(() => {
    setCompact(!compact);
    try {
      localStorage.setItem(SIDEBAR_KEY, String(!compact));
    } catch {
      // Storage can be disabled. Keep the choice for this session.
    }
  }, [compact]);

  useEffect(() => {
    function restore() {
      try {
        setCompact(localStorage.getItem(SIDEBAR_KEY) === "true");
      } catch {
        // The expanded layout is the default.
      }
      setModifier(/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ");
    }
    restore();
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.shiftKey || event.altKey ||
          !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b" ||
          !window.matchMedia("(min-width: 48rem)").matches) return;
      if (event.target instanceof HTMLElement &&
          (event.target.isContentEditable || event.target.closest("input, textarea, select, [role=textbox]"))) return;
      event.preventDefault();
      toggle();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggle]);

  return { compact, toggle, modifier };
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

  const tinkerEnabled = useTinkerEnabled();
  const activeSurface = resolveActiveSurface(pathname);
  const { compact, toggle, modifier } = useSidebar();
  const toggleLabel = compact ? "Expand sidebar" : "Collapse sidebar";
  const count = pnlState.pendingDecisionsCount;
  const badge = count > 0 ? (
    <span className={styles.badge} aria-hidden="true">{count > 99 ? "99+" : count}</span>
  ) : null;

  function item({ href, label, icon: Icon }: (typeof SURFACES)[number], mobile = false) {
    if(href==="/artifacts" && (!tinkerEnabled || mobile))return null;
    const chief = href === "/assistant" && !mobile;
    const name = chief ? "Ask Chief" : label;
    const inbox = href === "/inbox" && count > 0;
    return (
      <Link
        key={href}
        href={href}
        aria-label={inbox ? `${name}, ${count} pending` : name}
        aria-current={activeSurface === href ? "location" : undefined}
        data-tip={chief ? `${name}  ${modifier}J` : name}
        className={chief ? `${styles.item} ${styles.primary}` : styles.item}
      >
        <Icon aria-hidden size={mobile ? 18 : 17} />
        <span className={styles.label}>{name}</span>
        {chief && modifier && <kbd aria-hidden>{modifier}J</kbd>}
        {inbox && badge}
      </Link>
    );
  }

  return (
    <>
      <aside className={`dock-rail hidden md:flex ${styles.rail}`} data-compact={compact}>
        <div className={styles.header}>
          <Link href="/home" className="dock-wordmark rounded-lg">
            <span aria-hidden="true" />
            Dock
          </Link>
          <button
            type="button"
            className={styles.item}
            aria-label={toggleLabel}
            aria-expanded={!compact}
            aria-keyshortcuts="Meta+B Control+B"
            data-tip={`${toggleLabel}  ${modifier}B`}
            onClick={toggle}
          >
            {compact ? <PanelLeftOpen aria-hidden size={18} /> : <PanelLeftClose aria-hidden size={18} />}
          </button>
        </div>

        <nav aria-label="Workspace" className={styles.nav}>
          {item(CHIEF)}
          <button type="button" className={styles.item} data-tip={`Commands  ${modifier}K`}
            aria-label="Commands" aria-haspopup="dialog" onClick={openCommandPalette}>
            <Search aria-hidden size={17} />
            <span className={styles.label}>Commands</span>
            {modifier && <kbd aria-hidden>{modifier}K</kbd>}
          </button>
          <div className={styles.divider} />
          {SURFACES.filter(surface => surface !== SETTINGS && surface !== CHIEF).map(surface => item(surface))}
          <div className={styles.spacer} />
          <Link href="/onboarding?mode=venture" className={styles.item} data-tip="New venture" aria-label="New venture">
            <Plus aria-hidden size={17} />
            <span className={styles.label}>New venture</span>
          </Link>
          {item(SETTINGS)}
        </nav>

        <div className={styles.divider} />
        {!compact && (
          <div>
            <DesktopRailPnlMeter />
            {wallet && (
              <p className="mb-2 flex items-center gap-1.5 px-2.5 font-mono text-[10.5px] text-[var(--dock-ink-2)]">
                <span aria-hidden className="size-[5px] rounded-full bg-[var(--dock-ready)]" />
                <span className="sr-only">Wallet connected: </span>
                {wallet.length > 12 ? `${wallet.slice(0, 5)}…${wallet.slice(-4)}` : wallet}
              </p>
            )}
          </div>
        )}
        <button
          type="button"
          className={styles.item}
          aria-label="Sign out"
          data-tip="Sign out"
          onClick={async () => {
            const { createBrowserClient } = await import("@supabase/ssr");
            const supabase = createBrowserClient(
              process.env.NEXT_PUBLIC_SUPABASE_URL!,
              process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
            );
            await supabase.auth.signOut();
            // Unload workspace data held in memory when switching accounts.
            window.location.replace("/login");
          }}
        >
          <LogOut aria-hidden size={17} />
          <span className={styles.label}>Sign out</span>
        </button>
      </aside>

      <nav aria-label="Workspace" className={`dock-rail fixed inset-x-0 bottom-0 z-40 grid border-t md:hidden ${styles.mobile}`}>
        {SURFACES.map(surface => item(surface, true))}
      </nav>
    </>
  );
}
