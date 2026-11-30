import Link from "next/link"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { adminClient } from "@/lib/tenancy"
import { loadPublicSwarmReceipt } from "@/lib/swarm-share-server"

export const dynamic = "force-dynamic"

function formatUsd(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.max(0, cents) : 0
  return `$${(safe / 100).toFixed(2)}`
}

function formatDate(iso: string | null): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

function monogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  return name.slice(0, 2).toUpperCase() || "AG"
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>
}): Promise<Metadata> {
  const { token } = await params
  const receipt = await loadPublicSwarmReceipt(adminClient(), token).catch(() => null)
  if (!receipt) {
    return { title: "Swarm Receipt — Dock" }
  }
  const title = `${receipt.goal.slice(0, 72)} — Dock Swarm Receipt`
  const description =
    receipt.synthesis?.headline ??
    `${receipt.specialists.length}-specialist swarm receipt (${formatUsd(receipt.spentCents)} metered via Shipyard Inference).`
  return {
    title,
    description,
    openGraph: { title, description, type: "article" },
    twitter: { card: "summary_large_image", title, description },
  }
}

export default async function PublicSwarmReceiptPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const receipt = await loadPublicSwarmReceipt(adminClient(), token).catch(() => null)
  if (!receipt) notFound()

  const succeededCount = receipt.specialists.filter((s) => s.status === "succeeded").length
  const totalToolCalls = receipt.specialists.reduce((sum, s) => sum + s.toolSteps.length, 0)
  const completedLabel = formatDate(receipt.finishedAt ?? receipt.createdAt)

  return (
    <div
      className="min-h-screen"
      style={{
        backgroundColor: "var(--dock-canvas, #0a0a0b)",
        color: "var(--dock-ink, #f4f4f6)",
      }}
    >
      <header
        className="border-b"
        style={{
          backgroundColor: "var(--dock-canvas, #0a0a0b)",
          borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
        }}
      >
        <div className="mx-auto flex max-w-[920px] items-center justify-between gap-4 px-5 py-4 lg:px-8">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="text-[15px] font-semibold tracking-[-0.02em]"
              style={{ color: "var(--dock-ink, #f4f4f6)" }}
            >
              Dock
            </Link>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px]"
              style={{
                borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                color: "var(--dock-ink-2, #9b9ba4)",
              }}
            >
              <span
                aria-hidden="true"
                className="h-[5px] w-[5px] rounded-full"
                style={{ backgroundColor: "var(--dock-ready, #3ec97a)" }}
              />
              Verified swarm receipt
            </span>
          </div>

          <Link href="/" className="dock-action">
            Run your own swarm
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-[920px] space-y-6 px-5 py-10 lg:px-8">
        {/* Receipt Summary Card */}
        <article
          className="rounded-[10px] border"
          style={{
            backgroundColor: "var(--dock-panel, #0e0e10)",
            borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
          }}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 font-mono text-[11px] tabular-nums"
            style={{
              borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
              color: "var(--dock-ink-2, #9b9ba4)",
            }}
          >
            <span>
              {succeededCount}/{receipt.specialists.length} specialists completed
              {totalToolCalls > 0
                ? ` · ${totalToolCalls} live web tool call${totalToolCalls === 1 ? "" : "s"}`
                : ""}
              {completedLabel ? ` · ${completedLabel}` : ""}
            </span>
            <span
              className="inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] tabular-nums"
              style={{
                borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                color: "var(--dock-ink, #f4f4f6)",
              }}
            >
              {formatUsd(receipt.spentCents)} / {formatUsd(receipt.budgetCents)} metered
            </span>
          </div>

          <div className="p-5 sm:p-6">
            <h1
              className="text-[22px] font-medium leading-[1.3] tracking-[-0.02em] sm:text-[26px]"
              style={{ color: "var(--dock-ink, #f4f4f6)" }}
            >
              {receipt.goal}
            </h1>

            {receipt.economics.totalTokens !== null && (
              <div
                className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums"
                style={{ color: "#6b6b73" }}
              >
                <span>{receipt.economics.totalTokens.toLocaleString()} tokens</span>
                {receipt.economics.coordinationShare !== null && (
                  <span>
                    · {Math.round(receipt.economics.coordinationShare * 100)}% coordination
                  </span>
                )}
                {receipt.economics.cacheReadShare !== null && (
                  <span>
                    · {Math.round(receipt.economics.cacheReadShare * 100)}% cache read
                  </span>
                )}
                {receipt.economics.failoverCount > 0 && (
                  <span>
                    · {receipt.economics.failoverCount} gateway failover
                    {receipt.economics.failoverCount === 1 ? "" : "s"}
                  </span>
                )}
              </div>
            )}

            {/* Chief Synthesis */}
            {(receipt.synthesis?.headline || receipt.outputSummary) && (
              <div
                className="mt-5 rounded-[8px] border p-4 sm:p-5"
                style={{
                  backgroundColor: "var(--dock-canvas, #0a0a0b)",
                  borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className="font-mono text-[11px] uppercase tracking-[0.045em]"
                    style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
                  >
                    Chief of Staff executive verdict
                  </span>
                  {receipt.synthesis?.synthesizedBy &&
                  receipt.synthesis.synthesizedBy !== "deterministic" ? (
                    <span
                      className="rounded-[5px] border px-1.5 py-0.5 font-mono text-[10.5px]"
                      style={{
                        borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
                        color: "#6b6b73",
                      }}
                    >
                      {receipt.synthesis.synthesizedBy}
                    </span>
                  ) : null}
                </div>

                {receipt.synthesis?.headline ? (
                  <>
                    <p
                      className="mt-2.5 text-[15.5px] font-medium leading-[1.5]"
                      style={{ color: "var(--dock-ink, #f4f4f6)" }}
                    >
                      {receipt.synthesis.headline}
                    </p>
                    {receipt.synthesis.bullets.length > 0 && (
                      <ul
                        className="mt-3.5 space-y-2.5 border-t pt-3.5"
                        style={{ borderColor: "var(--dock-line, rgba(255,255,255,0.08))" }}
                      >
                        {receipt.synthesis.bullets.map((bullet, idx) => (
                          <li
                            key={`${bullet.role}-${idx}`}
                            className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3"
                          >
                            <span
                              className="w-28 shrink-0 font-mono text-[10.5px] uppercase tracking-[0.045em]"
                              style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
                            >
                              {bullet.role}
                            </span>
                            <span
                              className="min-w-0 flex-1 text-[13.5px] leading-[1.55]"
                              style={{ color: "var(--dock-ink, #f4f4f6)" }}
                            >
                              {bullet.takeaway}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <p
                    className="mt-2.5 whitespace-pre-wrap text-[13.5px] leading-[1.55]"
                    style={{ color: "var(--dock-ink, #f4f4f6)" }}
                  >
                    {receipt.outputSummary}
                  </p>
                )}
              </div>
            )}
          </div>
        </article>

        {/* Specialist Deliverables */}
        <section className="space-y-3">
          <h2
            className="font-mono text-[11px] uppercase tracking-[0.045em]"
            style={{ color: "var(--dock-ink-2, #9b9ba4)" }}
          >
            Specialist deliverables &amp; tool trail
          </h2>

          <div className="space-y-3">
            {receipt.specialists.map((spec, idx) => (
              <details
                key={`${spec.agentKey}-${idx}`}
                open={idx === 0}
                className="group rounded-[10px] border"
                style={{
                  backgroundColor: "var(--dock-panel, #0e0e10)",
                  borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
                }}
              >
                <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border font-mono text-[10.5px] font-medium"
                      style={{
                        borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                        color: "var(--dock-ink, #f4f4f6)",
                      }}
                    >
                      {monogram(spec.agentName)}
                    </span>
                    <span
                      className="text-[14px] font-medium"
                      style={{ color: "var(--dock-ink, #f4f4f6)" }}
                    >
                      {spec.agentName}
                    </span>
                    {spec.servedModel ? (
                      <span
                        className="rounded-[5px] border px-1.5 py-0.5 font-mono text-[10.5px]"
                        style={{
                          borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
                          color: "#6b6b73",
                        }}
                      >
                        {spec.servedModel}
                      </span>
                    ) : null}
                  </div>
                  <div
                    className="flex items-center gap-3 font-mono text-[11px] tabular-nums"
                    style={{ color: "#6b6b73" }}
                  >
                    {spec.toolSteps.length > 0 && (
                      <span>
                        {spec.toolSteps.length} tool call{spec.toolSteps.length === 1 ? "" : "s"}
                      </span>
                    )}
                    <span>{formatUsd(spec.spentCents)}</span>
                  </div>
                </summary>

                <div
                  className="space-y-4 border-t px-5 py-4"
                  style={{ borderColor: "var(--dock-line, rgba(255,255,255,0.08))" }}
                >
                  {spec.toolSteps.length > 0 && (
                    <div
                      className="rounded-[8px] border p-3"
                      style={{
                        backgroundColor: "var(--dock-canvas, #0a0a0b)",
                        borderColor: "var(--dock-line, rgba(255,255,255,0.08))",
                      }}
                    >
                      <p
                        className="font-mono text-[10.5px] uppercase tracking-[0.045em]"
                        style={{ color: "#6b6b73" }}
                      >
                        Tool receipts
                      </p>
                      <ol className="mt-2 space-y-1 font-mono text-[11.5px]" style={{ color: "var(--dock-ink-2, #9b9ba4)" }}>
                        {spec.toolSteps.map((step, sIdx) => (
                          <li key={`${step.tool}-${sIdx}`} className="truncate">
                            <span style={{ color: "#6b6b73" }}>
                              {String(sIdx + 1).padStart(2, "0")}{" "}
                            </span>
                            <span style={{ color: "var(--dock-ink, #f4f4f6)" }}>{step.tool}</span>
                            {(step.tool.startsWith("buoy_") || step.tool.includes("github")) && (
                              <span
                                className="ml-1.5 inline-block rounded border px-1 py-0 text-[9.5px] uppercase"
                                style={{
                                  borderColor: "var(--dock-line-2, rgba(255,255,255,0.14))",
                                  color: "var(--dock-ink, #f4f4f6)",
                                }}
                              >
                                {step.tool.startsWith("buoy_") ? "x402" : "github"}
                              </span>
                            )}{" "}
                            <span>{step.label}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  <div
                    className="whitespace-pre-wrap text-[13.5px] leading-[1.6]"
                    style={{ color: "var(--dock-ink, #f4f4f6)" }}
                  >
                    {spec.output ?? "No text output recorded."}
                  </div>
                </div>
              </details>
            ))}
          </div>
        </section>
      </main>
    </div>
  )
}
