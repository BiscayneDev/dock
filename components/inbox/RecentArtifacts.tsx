"use client"

import dynamic from "next/dynamic"
import { useEffect, useState } from "react"
import { ArrowUpRight, FileCode2 } from "lucide-react"

const Review = dynamic(() => import("@/components/artifacts/ArtifactReview").then((m) => m.ArtifactReview))
type Item = { id: string; title: string; version: number }

export function RecentArtifacts() {
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/inbox/artifacts", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return
        const rows = await response.json()
        if (Array.isArray(rows) && !controller.signal.aborted) setItems(rows)
      })
      .catch(() => {}) // Keep decisions usable if optional deliveries are unavailable.
    return () => controller.abort()
  }, [])
  if (!items.length) return null
  return (
    <section aria-label="Recent work" className="text-[var(--dock-ink)]">
      <h2 className="mb-1 text-[15px] font-semibold">Ready to review</h2>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => setActive(item.id)}
          className="group flex min-h-12 w-full items-center gap-3 border-b border-[var(--dock-line)] text-left text-sm hover:bg-[var(--dock-panel)]"
        >
          <FileCode2 size={16} aria-hidden className="shrink-0 text-[var(--dock-ink-2)]" />
          <span className="flex-1 truncate font-medium">{item.title}</span>
          <span className="font-mono text-xs text-[var(--dock-ink-2)]">v{item.version}</span>
          <span className="text-xs">Open</span>
          <ArrowUpRight size={16} aria-hidden className="mr-1 shrink-0" />
        </button>
      ))}
      {active && (
        <Review
          key={active}
          id={active}
          onClose={() => setActive(undefined)}
          onSaved={(version) =>
            setItems((rows) => rows.map((row) => (row.id === active ? { ...row, version } : row)))
          }
        />
      )}
    </section>
  )
}