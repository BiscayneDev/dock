"use client"

import type { ReactNode } from "react"
import type { BadgeStyle } from "./format"

export function Badge({ style, title }: { style: BadgeStyle; title?: string }) {
  return (
    <span
      className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em]"
      style={{
        color: style.color,
        backgroundColor: "transparent",
        borderColor: "var(--dock-line-2)",
      }}
      title={title}
      role="status"
    >
      {style.label}
    </span>
  )
}

export function SectionHeader({
  label,
  count,
  right,
}: {
  label: string
  count?: number | null
  right?: ReactNode
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2
        className="font-mono text-[11px] uppercase tracking-[0.045em] tabular-nums"
        style={{ color: "var(--dock-ink-2)" }}
      >
        {label}
        {typeof count === "number" ? (
          <span style={{ color: "#6b6b73" }}> · {count}</span>
        ) : null}
      </h2>
      {right}
    </div>
  )
}

export function EmptyState({
  title,
  body,
}: {
  icon?: string
  title: string
  body?: string
}) {
  return (
    <div
      className="rounded-[10px] border px-6 py-9"
      style={{
        borderColor: "var(--dock-line)",
        backgroundColor: "var(--dock-panel)",
      }}
    >
      <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
        {title}
      </p>
      {body ? (
        <p
          className="mt-1.5 max-w-[58ch] text-[13px] leading-[1.55]"
          style={{ color: "var(--dock-ink-2)" }}
        >
          {body}
        </p>
      ) : null}
    </div>
  )
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <p
      className="rounded-[10px] border px-4 py-3 text-[13px]"
      style={{
        color: "#f0b9b9",
        backgroundColor: "var(--dock-panel)",
        borderColor: "rgba(240, 185, 185, 0.28)",
      }}
      role="alert"
    >
      {message}
    </p>
  )
}

export function LoadingPanel({ label }: { label: string }) {
  return (
    <div
      className="flex items-center gap-2.5 rounded-[10px] border px-5 py-7 text-[13px]"
      style={{
        borderColor: "var(--dock-line)",
        backgroundColor: "var(--dock-panel)",
        color: "var(--dock-ink-2)",
      }}
      role="status"
      aria-live="polite"
    >
      <span
        aria-hidden="true"
        className="inline-block h-3 w-3 animate-spin rounded-full border border-current border-t-transparent motion-reduce:animate-none"
      />
      {label}
    </div>
  )
}

export function GhostButton({
  children,
  onClick,
  disabled,
  title,
  type = "button",
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  title?: string
  type?: "button" | "submit"
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
      style={{
        backgroundColor: "transparent",
        color: "var(--dock-ink)",
        borderColor: "var(--dock-line-2)",
      }}
    >
      {children}
    </button>
  )
}

export function GoldButton({
  children,
  onClick,
  disabled,
  title,
  type = "button",
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  title?: string
  type?: "button" | "submit"
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="dock-action disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
    >
      {children}
    </button>
  )
}
