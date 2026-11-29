import Link from "next/link"
import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import { type AlertRecord } from "@/lib/alerts"
import { summarizeProject } from "@/lib/summaries"
import { getProjectWarRoom } from "@/app/api/projects/[name]/route"
import { ProjectActions } from "./ProjectActions"

function relativeTime(iso: string): string {
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return "recently"
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60_000)
  const hrs = Math.floor(diff / 3_600_000)
  const days = Math.floor(diff / 86_400_000)
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  if (hrs < 24) return `${hrs}h ago`
  if (days < 30) return `${days}d ago`
  return `${Math.floor(days / 30)}mo ago`
}

function sectionCard(children: ReactNode) {
  return (
    <div
      className="rounded-[10px] border p-5"
      style={{
        backgroundColor: "var(--dock-panel)",
        borderColor: "var(--dock-line)",
      }}
    >
      {children}
    </div>
  )
}

export default async function ProjectWarRoomPage({
  params,
}: {
  params: Promise<{ name: string }>
}) {
  const { name } = await params
  const projectName = decodeURIComponent(name)

  const warRoom = await getProjectWarRoom(projectName)
  if (!warRoom) notFound()

  const { project, relatedConversations, relatedTasks, relatedAlerts } = warRoom
  const summary = summarizeProject({
    project,
    relatedTasks,
    relatedAlerts,
    relatedConversations,
  })
  const openAlerts = relatedAlerts.filter((alert) => alert.status !== "resolved")
  const topAlert = openAlerts[0]
  const activeTask = relatedTasks[0]
  const activeConversation = relatedConversations[0]

  const ciLabel = project.latestRun
    ? `${project.latestRun.name} · ${project.latestRun.status}${
        project.latestRun.conclusion ? ` · ${project.latestRun.conclusion}` : ""
      }`
    : "No recent CI run"

  return (
    <div className="mx-auto max-w-[920px] space-y-6 px-5 pb-24 pt-2 lg:px-8">
      <div className="space-y-3">
        <Link
          href="/work?tab=projects"
          className="inline-flex items-center font-mono text-[11px] transition-colors hover:underline underline-offset-4"
          style={{ color: "var(--dock-ink-2)" }}
        >
          &lt;- Back to Projects
        </Link>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="dock-entry-title" style={{ color: "var(--dock-ink)" }}>
              {project.name}
            </h1>
            <p className="mt-1.5 text-[14px]" style={{ color: "var(--dock-ink-2)" }}>
              Project war room — repository health, open blockers, and remediation actions.
            </p>
          </div>
          <a
            href={project.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[36px] shrink-0 items-center rounded-[8px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors hover:bg-[var(--dock-selection)] [@media(pointer:coarse)]:min-h-[44px]"
            style={{
              borderColor: "var(--dock-line-2)",
              color: "var(--dock-ink)",
            }}
          >
            Open on GitHub -&gt;
          </a>
        </div>
      </div>

      {sectionCard(
        <div className="space-y-3">
          <h2
            className="font-mono text-[11px] uppercase tracking-[0.045em]"
            style={{ color: "var(--dock-ink-2)" }}
          >
            Repository overview
          </h2>
          <p className="text-[14px] leading-[1.55]" style={{ color: "var(--dock-ink)" }}>
            {project.description || "No repository description."}
          </p>
          <div
            className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums"
            style={{ color: "#6b6b73" }}
          >
            <span>Updated {relativeTime(project.updatedAt)}</span>
            <span>{project.primaryLanguage?.name || "Unknown language"}</span>
            <span>{project.isPrivate ? "Private" : "Public"}</span>
            <span>{relatedTasks.length} tasks</span>
            <span>{openAlerts.length} open alerts</span>
          </div>
        </div>,
      )}

      {summary
        ? sectionCard(
            <div className="space-y-4">
              <div className="space-y-2">
                <h2
                  className="font-mono text-[11px] uppercase tracking-[0.045em]"
                  style={{ color: "var(--dock-ink-2)" }}
                >
                  Executive remediation brief
                </h2>
                <p
                  className="whitespace-pre-wrap text-[14px] leading-[1.6]"
                  style={{ color: "var(--dock-ink)" }}
                >
                  {summary}
                </p>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <div
                  className="rounded-[8px] border p-4"
                  style={{
                    backgroundColor: "var(--dock-canvas)",
                    borderColor: "var(--dock-line)",
                  }}
                >
                  <p
                    className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
                    style={{ color: "#6b6b73" }}
                  >
                    What to do now
                  </p>
                  <p className="mt-2 text-[13.5px] font-medium" style={{ color: "var(--dock-ink)" }}>
                    {topAlert
                      ? topAlert.title
                      : activeTask
                        ? activeTask.title
                        : "No immediate blocker"}
                  </p>
                  <p className="mt-1 text-[12.5px] leading-[1.45]" style={{ color: "var(--dock-ink-2)" }}>
                    {topAlert
                      ? topAlert.summary
                      : activeTask
                        ? `${activeTask.priority} priority · ${activeTask.column} · ${activeTask.assignee}`
                        : "Stage a swarm brief or pick the next task."}
                  </p>
                </div>

                <div
                  className="rounded-[8px] border p-4"
                  style={{
                    backgroundColor: "var(--dock-canvas)",
                    borderColor: "var(--dock-line)",
                  }}
                >
                  <p
                    className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
                    style={{ color: "#6b6b73" }}
                  >
                    Likely owner
                  </p>
                  <p className="mt-2 text-[13.5px] font-medium" style={{ color: "var(--dock-ink)" }}>
                    {activeTask?.assignee ?? "Builder"}
                  </p>
                  <p className="mt-1 text-[12.5px] leading-[1.45]" style={{ color: "var(--dock-ink-2)" }}>
                    {activeConversation ? activeConversation.title : "Ready for specialist dispatch"}
                  </p>
                </div>

                <div
                  className="rounded-[8px] border p-4"
                  style={{
                    backgroundColor: "var(--dock-canvas)",
                    borderColor: "var(--dock-line)",
                  }}
                >
                  <p
                    className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
                    style={{ color: "#6b6b73" }}
                  >
                    Pipeline &amp; alerts
                  </p>
                  <p className="mt-2 text-[13.5px] font-medium tabular-nums" style={{ color: "var(--dock-ink)" }}>
                    {openAlerts.length > 0
                      ? `${openAlerts.length} open alert${openAlerts.length === 1 ? "" : "s"}`
                      : "0 open alerts"}
                  </p>
                  <p className="mt-1 text-[12.5px] leading-[1.45]" style={{ color: "var(--dock-ink-2)" }}>
                    {ciLabel}
                  </p>
                </div>

                <div
                  className="rounded-[8px] border p-4 md:col-span-3"
                  style={{
                    backgroundColor: "var(--dock-canvas)",
                    borderColor: "var(--dock-line)",
                  }}
                >
                  <p
                    className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
                    style={{ color: "#6b6b73" }}
                  >
                    Remediation loop
                  </p>
                  <div className="mt-2.5 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="max-w-xl">
                      <p className="text-[14px] font-medium" style={{ color: "var(--dock-ink)" }}>
                        Dispatch remediation swarm or stage a board task
                      </p>
                      <p className="mt-1 text-[12.5px] leading-[1.45]" style={{ color: "var(--dock-ink-2)" }}>
                        Stages a $0 proposed 4-agent remediation brief on Work or adds an enriched task to your Board.
                      </p>
                    </div>
                    <div className="shrink-0">
                      <ProjectActions
                        projectName={project.name}
                        taskTitle={topAlert ? `Fix ${topAlert.title}` : `Stabilize ${project.name}`}
                        taskDescription={topAlert ? topAlert.summary : summary}
                        taskPriority={
                          topAlert?.severity === "critical"
                            ? "high"
                            : topAlert?.severity === "warning"
                              ? "medium"
                              : "low"
                        }
                        taskAssignee={activeTask?.assignee ?? "builder"}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>,
          )
        : null}

      <div className="grid gap-4 lg:grid-cols-2">
        {sectionCard(
          <div className="space-y-3">
            <h2
              className="font-mono text-[11px] uppercase tracking-[0.045em]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Related tasks
            </h2>
            {relatedTasks.length === 0 ? (
              <p className="text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
                No related tasks on the board.
              </p>
            ) : (
              <div className="space-y-2.5">
                {relatedTasks.map((task) => (
                  <div
                    key={task.id}
                    className="rounded-[8px] border p-3.5"
                    style={{
                      backgroundColor: "var(--dock-canvas)",
                      borderColor: "var(--dock-line)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[13.5px] font-medium" style={{ color: "var(--dock-ink)" }}>
                        {task.title}
                      </p>
                      <span
                        className="font-mono text-[10.5px] uppercase"
                        style={{ color: "#6b6b73" }}
                      >
                        {task.column}
                      </span>
                    </div>
                    {task.description ? (
                      <p className="mt-1.5 text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
                        {task.description}
                      </p>
                    ) : null}
                    <div
                      className="mt-2.5 flex flex-wrap gap-2 font-mono text-[11px]"
                      style={{ color: "#6b6b73" }}
                    >
                      <span>{task.priority} priority</span>
                      <span>· {task.assignee}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>,
        )}

        {sectionCard(
          <div className="space-y-3">
            <h2
              className="font-mono text-[11px] uppercase tracking-[0.045em]"
              style={{ color: "var(--dock-ink-2)" }}
            >
              Pull requests &amp; CI
            </h2>
            <div
              className="rounded-[8px] border p-4"
              style={{
                backgroundColor: "var(--dock-canvas)",
                borderColor: "var(--dock-line)",
              }}
            >
              <p className="font-mono text-[12px] tabular-nums" style={{ color: "var(--dock-ink)" }}>
                {project.openPRs.length} open pull request{project.openPRs.length === 1 ? "" : "s"}
              </p>
              <div className="mt-2.5 space-y-2">
                {project.openPRs.length === 0 ? (
                  <p className="text-[13px]" style={{ color: "var(--dock-ink-2)" }}>
                    No open pull requests.
                  </p>
                ) : (
                  project.openPRs.map((pr) => (
                    <a
                      key={pr.number}
                      href={pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block text-[13px] underline-offset-4 hover:underline"
                      style={{ color: "var(--dock-ink)" }}
                    >
                      #{pr.number} {pr.title}
                    </a>
                  ))
                )}
              </div>
              <div
                className="mt-4 border-t pt-3 font-mono text-[11.5px]"
                style={{ borderColor: "var(--dock-line)", color: "var(--dock-ink-2)" }}
              >
                {project.latestRun ? (
                  <a
                    href={project.latestRun.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline-offset-4 hover:underline"
                  >
                    {ciLabel}
                  </a>
                ) : (
                  <span style={{ color: "#6b6b73" }}>No recent CI runs.</span>
                )}
              </div>
            </div>
          </div>,
        )}

        {relatedAlerts.length > 0 &&
          sectionCard(
            <div className="space-y-3">
              <h2
                className="font-mono text-[11px] uppercase tracking-[0.045em]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Related alerts
              </h2>
              <div className="space-y-2.5">
                {relatedAlerts.map((alert) => (
                  <AlertItem key={alert.id} alert={alert} />
                ))}
              </div>
            </div>,
          )}

        {relatedConversations.length > 0 &&
          sectionCard(
            <div className="space-y-3">
              <h2
                className="font-mono text-[11px] uppercase tracking-[0.045em]"
                style={{ color: "var(--dock-ink-2)" }}
              >
                Chief threads
              </h2>
              <div className="space-y-2.5">
                {relatedConversations.map((conversation) => (
                  <div
                    key={conversation.id}
                    className="rounded-[8px] border p-3.5"
                    style={{
                      backgroundColor: "var(--dock-canvas)",
                      borderColor: "var(--dock-line)",
                    }}
                  >
                    <Link
                      href={`/assistant?prefill=${encodeURIComponent(`Review ${project.name}: ${conversation.title}`)}`}
                      className="text-[13.5px] font-medium underline-offset-4 hover:underline"
                      style={{ color: "var(--dock-ink)" }}
                    >
                      {conversation.title}
                    </Link>
                    <div
                      className="mt-1.5 flex flex-wrap gap-3 font-mono text-[11px]"
                      style={{ color: "#6b6b73" }}
                    >
                      <span>{conversation.agent}</span>
                      <span>· {conversation.status}</span>
                      <span>· Updated {relativeTime(conversation.updatedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>,
          )}
      </div>
    </div>
  )
}

function AlertItem({ alert }: { alert: AlertRecord }) {
  return (
    <div
      className="rounded-[8px] border p-3.5"
      style={{
        backgroundColor: "var(--dock-canvas)",
        borderColor: alert.severity === "critical" ? "rgba(240, 185, 185, 0.28)" : "var(--dock-line)",
      }}
    >
      <div
        className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] uppercase"
        style={{ color: alert.severity === "critical" ? "#f0b9b9" : "var(--dock-ink-2)" }}
      >
        <span>{alert.severity}</span>
        <span>· {alert.status}</span>
      </div>
      <p className="mt-2 text-[13.5px] font-medium" style={{ color: "var(--dock-ink)" }}>
        {alert.title}
      </p>
      <p className="mt-1 text-[12.5px]" style={{ color: "var(--dock-ink-2)" }}>
        {alert.summary}
      </p>
    </div>
  )
}
