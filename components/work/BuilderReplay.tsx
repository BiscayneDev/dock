import { benchmark } from "@/lib/factory/benchmark"

export default function BuilderReplay() {
  const report = benchmark()
  return (
    <details className="mb-6 rounded-xl border border-current/15 p-4 text-sm">
      <summary className="cursor-pointer font-medium">Builder benchmark · Synthetic partnership dashboard</summary>
      <p className="my-3">Offline mocks only. Nanocode unavailable. No model calls or live decisions.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {report.comparisons.map(row => (
          <section key={row.variant}>
            <h3 className="font-medium">{row.variant} · {row.successes}/{row.runs.length} verified</h3>
            <p>{row.retries} revisions · {row.simulatedDecisions} simulated approvals · {row.elapsedMs.toFixed(1)} ms local</p>
            <p>Model cost and cost per verified result unknown</p>
            {row.runs.map(({ split, state }) => (
              <details key={split} className="mt-2">
                <summary className="cursor-pointer">{split} · {state.status} · {state.reason}</summary>
                <ol className="ml-4 list-decimal break-words text-xs">
                  {state.history.map((event, i) => (
                    <li key={i} className="my-1 [overflow-wrap:anywhere]">
                      {event.stage} · {event.result} · {event.evidence}
                    </li>
                  ))}
                </ol>
              </details>
            ))}
          </section>
        ))}
      </div>
      {report.proposal && <p className="mt-4">{report.proposal}</p>}
    </details>
  )
}
