"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"

type Props = {
  projectName: string
  taskTitle: string
  taskDescription: string
  taskPriority?: "high" | "medium" | "low"
  taskAssignee?: string
}

export function ProjectActions({
  projectName,
  taskTitle,
  taskDescription,
  taskPriority = "medium",
  taskAssignee = "builder",
}: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")

  async function stageRemediationSwarm() {
    if (busy) return
    setBusy(true)
    setMessage("")
    try {
      const goal = `${taskTitle} (${projectName}): ${taskDescription}`.replace(/\s+/g, " ").trim().slice(0, 240)
      const res = await fetch("/api/swarm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "compose", goal, budgetCents: 40 }),
      })
      if (!res.ok) throw new Error("Could not stage swarm brief")
      router.push("/work")
      router.refresh()
    } catch {
      setMessage("Could not stage remediation swarm")
    } finally {
      setBusy(false)
    }
  }

  async function createBoardTask() {
    if (busy) return
    setBusy(true)
    setMessage("")
    try {
      const createRes = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: taskTitle,
          description: taskDescription,
          column: "backlog",
          priority: taskPriority,
          assignee: taskAssignee,
          tags: [projectName, "risk", "war-room"],
        }),
      })
      if (!createRes.ok) throw new Error("Failed to create task")
      router.push("/work?tab=board")
      router.refresh()
    } catch {
      setMessage("Could not create board task")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        onClick={() => void stageRemediationSwarm()}
        disabled={busy}
        className="dock-action disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
      >
        {busy ? "Staging…" : "Stage remediation swarm"}
      </button>
      <button
        type="button"
        onClick={() => void createBoardTask()}
        disabled={busy}
        className="inline-flex min-h-[36px] items-center justify-center rounded-[8px] border px-3 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/65 [@media(pointer:coarse)]:min-h-[44px]"
        style={{
          borderColor: "var(--dock-line-2)",
          color: "var(--dock-ink)",
        }}
      >
        Add to Board
      </button>
      {message ? (
        <p className="text-[12.5px]" style={{ color: "#f0b9b9" }} role="alert">
          {message}
        </p>
      ) : null}
    </div>
  )
}
