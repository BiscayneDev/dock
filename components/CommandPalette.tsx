"use client"

import { useState, useEffect, useRef, useCallback } from "react"
import { useRouter } from "next/navigation"
import {
  LayoutDashboard,
  CheckSquare,
  Bell,
  Users,
  Folder,
  Calendar,
  Brain,
  Settings,
  TrendingUp,
  MessageSquare,
  SlidersHorizontal,
  Search,
  Plus,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"

// ── Command definitions ──────────────────────────────────────────────────────

type CommandCategory = "surface" | "view" | "action"

interface CommandItem {
  id: string
  label: string
  description?: string
  icon: LucideIcon
  category: CommandCategory
  keywords: string[]
  action: () => void
}

function useCommands(): CommandItem[] {
  const router = useRouter()
  const go = useCallback((path: string) => () => router.push(path), [router])

  return [
    // Surfaces (6)
    {
      id: "nav-inbox",
      label: "Inbox",
      description: "Approvals, questions, and blockers waiting on you",
      icon: Bell,
      category: "surface",
      keywords: ["inbox", "approvals", "decisions", "alerts", "activity"],
      action: go("/inbox"),
    },
    {
      id: "nav-work",
      label: "Work",
      description: "Morning brief, missions, runs, and projects",
      icon: LayoutDashboard,
      category: "surface",
      keywords: ["work", "brief", "home", "overview", "dashboard"],
      action: go("/work"),
    },
    {
      id: "nav-chief",
      label: "Chief",
      description: "Direct chat with your Chief of Staff",
      icon: MessageSquare,
      category: "surface",
      keywords: ["chief", "assistant", "chat", "conversations", "messages"],
      action: go("/assistant"),
    },
    {
      id: "nav-agents",
      label: "Agents",
      description: "Agent roster, roles, and models",
      icon: Users,
      category: "surface",
      keywords: ["agents", "team", "roster", "scout", "builder", "baron"],
      action: go("/agents"),
    },
    {
      id: "nav-knowledge",
      label: "Knowledge",
      description: "Memory, skills, and research docs",
      icon: Brain,
      category: "surface",
      keywords: ["knowledge", "memory", "skills", "docs", "notes", "intel"],
      action: go("/knowledge"),
    },
    {
      id: "nav-settings",
      label: "Settings",
      description: "Configuration, billing, and connections",
      icon: Settings,
      category: "surface",
      keywords: ["settings", "config", "setup", "preferences", "integrations"],
      action: go("/settings"),
    },

    // Views & Sub-tabs (5)
    {
      id: "view-work-board",
      label: "Work · Missions board",
      description: "Kanban board of queued and active tasks",
      icon: CheckSquare,
      category: "view",
      keywords: ["missions", "board", "kanban", "tasks", "todo"],
      action: go("/work?tab=board"),
    },
    {
      id: "view-work-projects",
      label: "Work · Projects & CI",
      description: "Connected GitHub repositories and build status",
      icon: Folder,
      category: "view",
      keywords: ["projects", "github", "repos", "ci", "pr"],
      action: go("/work?tab=projects"),
    },
    {
      id: "view-knowledge-curation",
      label: "Knowledge · Curation & flags",
      description: "Review flagged facts and curator proposals",
      icon: SlidersHorizontal,
      category: "view",
      keywords: ["curation", "flags", "memory", "curator", "review"],
      action: go("/knowledge?tab=curation"),
    },
    {
      id: "view-settings-billing",
      label: "Settings · Billing & usage",
      description: "Spend, budgets, wallets, and token usage",
      icon: TrendingUp,
      category: "view",
      keywords: ["billing", "usage", "costs", "spend", "budget", "treasury", "wallet"],
      action: go("/settings?tab=billing"),
    },
    {
      id: "view-settings-automation",
      label: "Settings · Automation & schedules",
      description: "Scheduled jobs, listeners, and triggers",
      icon: Calendar,
      category: "view",
      keywords: ["automation", "schedules", "cron", "jobs", "watchers"],
      action: go("/settings?tab=automation"),
    },

    // Actions (2)
    {
      id: "act-new-venture",
      label: "Launch a new venture",
      description: "Configure a new venture brief",
      icon: Plus,
      category: "action",
      keywords: ["launch", "new", "venture", "project", "onboarding", "create"],
      action: go("/onboarding?mode=venture"),
    },
    {
      id: "act-ask-chief",
      label: "Ask Chief of Staff",
      description: "Start a conversation or delegate work",
      icon: MessageSquare,
      category: "action",
      keywords: ["ask", "chief", "delegate", "talk", "assistant", "message"],
      action: go("/assistant"),
    },
  ]
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function matchesQuery(command: CommandItem, query: string): boolean {
  const q = query.toLowerCase()
  if (command.label.toLowerCase().includes(q)) return true
  if (command.description?.toLowerCase().includes(q)) return true
  return command.keywords.some((k) => k.includes(q))
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean(target.closest('[contenteditable="true"]'))
  )
}

const CATEGORY_LABELS: Record<CommandCategory, string> = {
  surface: "Surfaces",
  view: "Views & sub-tabs",
  action: "Actions",
}

const KBD_STYLE = {
  backgroundColor: "#0A0A0B",
  border: "1px solid rgba(255, 255, 255, 0.14)",
  color: "#A1A1A8",
} as const

// ── Component ────────────────────────────────────────────────────────────────

const OPEN_PALETTE = "dock:open-command-palette"

export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_PALETTE))
}

export function CommandPalette() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const commands = useCommands()

  const filtered = query.trim()
    ? commands.filter((c) => matchesQuery(c, query))
    : commands

  // Group by category
  const grouped: { category: CommandCategory; items: CommandItem[] }[] = []
  const seen = new Set<CommandCategory>()
  for (const item of filtered) {
    if (!seen.has(item.category)) {
      seen.add(item.category)
      grouped.push({ category: item.category, items: [] })
    }
    grouped.find((g) => g.category === item.category)!.items.push(item)
  }

  const flatFiltered = grouped.flatMap((g) => g.items)
  const activeIndex = flatFiltered.length === 0 ? 0 : Math.min(selectedIndex, flatFiltered.length - 1)

  // ── Global keyboard shortcuts (⌘K palette, ⌘J Chief; ⌘P left to browser Print) ──

  useEffect(() => {
    function showPalette() {
      setOpen(true)
      setQuery("")
      setSelectedIndex(0)
    }

    function onWindowKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()

      if (key === "k") {
        e.preventDefault()
        setOpen((prev) => !prev)
        setQuery("")
        setSelectedIndex(0)
        return
      }

      if (key === "j") {
        if (isEditableTarget(e.target)) return
        e.preventDefault()
        setOpen(false)
        router.push("/assistant")
      }
    }
    window.addEventListener("keydown", onWindowKeyDown)
    window.addEventListener(OPEN_PALETTE, showPalette)
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown)
      window.removeEventListener(OPEN_PALETTE, showPalette)
    }
  }, [router])

  // Focus input when opening
  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => inputRef.current?.focus(), 10)
      return () => window.clearTimeout(id)
    }
  }, [open])

  // Scroll selected item into view
  useEffect(() => {
    if (!listRef.current) return
    const items = listRef.current.querySelectorAll("[data-cmd-item]")
    items[activeIndex]?.scrollIntoView({ block: "nearest" })
  }, [activeIndex])

  // ── Item keyboard nav ──────────────────────────────────────────────────

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setSelectedIndex((i) => Math.min(i + 1, Math.max(flatFiltered.length - 1, 0)))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setSelectedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === "Enter" && flatFiltered[activeIndex]) {
      e.preventDefault()
      flatFiltered[activeIndex].action()
      setOpen(false)
    } else if (e.key === "Escape") {
      e.preventDefault()
      setOpen(false)
    }
  }

  if (!open) return null

  let itemIndex = -1

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center pt-[16vh]"
      onClick={() => setOpen(false)}
    >
      {/* Backdrop */}
      <div className="absolute inset-0" style={{ backgroundColor: "rgba(0, 0, 0, 0.68)" }} />

      {/* Palette */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative mx-4 w-full max-w-lg overflow-hidden rounded-[10px]"
        style={{
          backgroundColor: "#0E0E10",
          border: "1px solid rgba(255, 255, 255, 0.14)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.65)",
          color: "#EDEDEF",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search input */}
        <div
          className="flex items-center gap-3 px-4 py-3"
          style={{
            backgroundColor: "#0A0A0B",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
          }}
        >
          <Search size={15} className="shrink-0" style={{ color: "#6B6B73" }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelectedIndex(0)
            }}
            onKeyDown={handleKeyDown}
            placeholder="Jump to a surface or run an action…"
            className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-[#6B6B73]"
            style={{ color: "#EDEDEF" }}
          />
          <kbd
            className="hidden items-center rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] leading-none md:inline-flex"
            style={KBD_STYLE}
          >
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-80 overflow-y-auto py-1.5">
          {flatFiltered.length === 0 && (
            <div className="px-4 py-8 text-center text-[13px]" style={{ color: "#6B6B73" }}>
              No matching commands.
            </div>
          )}

          {grouped.map((group) => (
            <div key={group.category} className="py-1">
              <p
                className="px-4 pb-1 pt-1.5 font-mono text-[10.5px] uppercase tracking-[0.06em]"
                style={{ color: "#6B6B73" }}
              >
                {CATEGORY_LABELS[group.category]}
              </p>
              {group.items.map((cmd) => {
                itemIndex++
                const idx = itemIndex
                const isSelected = idx === activeIndex
                const Icon = cmd.icon
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    data-cmd-item
                    className="flex min-h-[40px] w-full items-center gap-3 px-4 py-2 text-left text-[13.5px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/65"
                    style={{
                      backgroundColor: isSelected ? "rgba(255, 255, 255, 0.06)" : "transparent",
                      color: isSelected ? "#EDEDEF" : "#A1A1A8",
                    }}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      cmd.action()
                      setOpen(false)
                    }}
                  >
                    <Icon
                      size={15}
                      className="shrink-0"
                      style={{ color: isSelected ? "#EDEDEF" : "#6B6B73" }}
                    />
                    <div className="min-w-0 flex-1 truncate">
                      <span
                        className="font-medium"
                        style={{ color: isSelected ? "#EDEDEF" : "#A1A1A8" }}
                      >
                        {cmd.label}
                      </span>
                      {cmd.description && (
                        <span className="ml-2 text-[12px]" style={{ color: "#6B6B73" }}>
                          {cmd.description}
                        </span>
                      )}
                    </div>
                    {isSelected ? (
                      <kbd
                        aria-hidden="true"
                        className="shrink-0 rounded-[4px] px-1.5 py-0.5 font-mono text-[10px] leading-none"
                        style={KBD_STYLE}
                      >
                        ↵
                      </kbd>
                    ) : null}
                  </button>
                )
              })}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div
          className="flex items-center gap-4 px-4 py-2 font-mono text-[11px]"
          style={{
            borderTop: "1px solid rgba(255, 255, 255, 0.08)",
            backgroundColor: "#0A0A0B",
            color: "#6B6B73",
          }}
        >
          <span className="flex items-center gap-1.5">
            <kbd className="rounded-[4px] px-1 py-0.5 text-[10px] leading-none" style={KBD_STYLE}>
              ↑↓
            </kbd>
            navigate
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="rounded-[4px] px-1 py-0.5 text-[10px] leading-none" style={KBD_STYLE}>
              ↵
            </kbd>
            open
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="rounded-[4px] px-1 py-0.5 text-[10px] leading-none" style={KBD_STYLE}>
              ESC
            </kbd>
            close
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <kbd className="rounded-[4px] px-1.5 py-0.5 text-[10px] leading-none" style={KBD_STYLE}>
              ⌘J
            </kbd>
            chief
          </span>
        </div>
      </div>
    </div>
  )
}
