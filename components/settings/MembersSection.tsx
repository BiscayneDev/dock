"use client"

import { useCallback, useEffect, useState } from "react"

// Workspace roster. Any member sees the list; owners/admins get role controls and
// removal. The API is the authority; this component mirrors its 403/400 messages.

interface MemberView {
  userId: string
  role: "owner" | "admin" | "member"
  displayName: string | null
  email: string | null
  joinedAt: string | null
  invitedBy: string | null
  isOwner: boolean
}

function joinedLabel(iso: string | null): string {
  if (!iso) return "Founding member"
  const date = new Date(iso)
  return Number.isFinite(date.getTime()) ? `Joined ${date.toLocaleDateString()}` : "Joined"
}

function roleLabel(role: MemberView["role"]): string {
  return role === "owner" ? "Owner" : role === "admin" ? "Admin" : "Member"
}

export default function MembersSection() {
  const [members, setMembers] = useState<MemberView[] | null>(null)
  const [viewerRole, setViewerRole] = useState<MemberView["role"] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const canManage = viewerRole === "owner" || viewerRole === "admin"

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/workspace/members", { cache: "no-store" })
      const data = (await res.json().catch(() => ({}))) as {
        members?: MemberView[]
        viewerRole?: MemberView["role"]
        error?: string
      }
      if (!res.ok || !Array.isArray(data.members)) throw new Error(data.error ?? "Could not load members.")
      setMembers(data.members)
      setViewerRole(data.viewerRole ?? null)
      setError(null)
    } catch (err) {
      setMembers([])
      setError(err instanceof Error ? err.message : "Could not load members.")
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function changeRole(member: MemberView, role: "admin" | "member") {
    setPendingId(member.userId)
    setError(null)
    try {
      const res = await fetch("/api/workspace/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.userId, role }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error ?? "Could not update the member.")
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the member.")
    } finally {
      setPendingId(null)
    }
  }

  async function remove(member: MemberView) {
    setPendingId(member.userId)
    setError(null)
    try {
      const res = await fetch(`/api/workspace/members?userId=${encodeURIComponent(member.userId)}`, {
        method: "DELETE",
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(data.error ?? "Could not remove the member.")
      setConfirmId(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the member.")
    } finally {
      setPendingId(null)
    }
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-[15px] font-medium" style={{ color: "var(--dock-ink)" }}>
          Members
        </h2>
        <p className="mt-1 text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
          People who can work in this workspace. Owners and admins can invite, promote and remove members.
        </p>
      </div>

      <div
        className="overflow-hidden rounded-[10px] border"
        style={{ backgroundColor: "var(--dock-panel)", borderColor: "var(--dock-line)" }}
      >
        {members === null ? (
          <div className="p-6 text-center text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            Loading members…
          </div>
        ) : members.length === 0 ? (
          <div className="p-6 text-center text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
            No members yet.
          </div>
        ) : (
          <ul>
            {members.map((member) => (
              <li
                key={member.userId}
                className="flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-b-0"
                style={{ borderColor: "var(--dock-line)" }}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px]" style={{ color: "var(--dock-ink)" }}>
                    {member.displayName || member.email || "Member"}
                    {member.isOwner && (
                      <span
                        className="ml-2 rounded-full px-2 py-0.5 text-[10px] font-medium"
                        style={{ backgroundColor: "var(--dock-selection)", color: "var(--dock-ink-2)" }}
                      >
                        Owner
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 truncate text-[12px]" style={{ color: "var(--dock-ink-2)" }}>
                    {member.displayName && member.email ? `${member.email} · ` : ""}
                    {joinedLabel(member.joinedAt)}
                  </p>
                </div>

                {canManage && !member.isOwner ? (
                  <select
                    aria-label={`Role for ${member.displayName || member.email || "member"}`}
                    value={member.role}
                    disabled={pendingId === member.userId}
                    onChange={(e) => changeRole(member, e.target.value === "admin" ? "admin" : "member")}
                    className="min-h-[32px] rounded-[8px] border px-2 py-1 text-[12.5px] outline-none disabled:opacity-50"
                    style={{
                      backgroundColor: "var(--dock-panel)",
                      borderColor: "var(--dock-line-2)",
                      color: "var(--dock-ink)",
                    }}
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                ) : (
                  <span className="text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
                    {roleLabel(member.role)}
                  </span>
                )}

                {canManage && !member.isOwner && (
                  confirmId === member.userId ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => remove(member)}
                        disabled={pendingId === member.userId}
                        className="rounded-[8px] px-2.5 py-1 text-[12.5px] disabled:opacity-50"
                        style={{ backgroundColor: "rgba(239,68,68,0.15)", color: "#ef4444" }}
                      >
                        {pendingId === member.userId ? "Removing…" : "Confirm remove"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmId(null)}
                        className="rounded-[8px] px-2.5 py-1 text-[12.5px]"
                        style={{ backgroundColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmId(member.userId)}
                      className="rounded-[8px] px-2.5 py-1 text-[12.5px] transition-colors hover:bg-[var(--dock-selection)]"
                      style={{ backgroundColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
                    >
                      Remove
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {members && members.length === 1 && (
        <p className="text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
          It is just you in this workspace. Create an invite above to add a teammate.
        </p>
      )}

      {error && (
        <p className="text-[12.5px]" style={{ color: "#ef4444" }} role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
