"use client"

import { useId, useState } from "react"

type Review = {
  revision: number
  rating: "useful" | "change" | "withdraw" | null
  lesson: string | null
  share: boolean
  outputHash: string | null
  stale: boolean
}

async function fingerprint(output: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(output))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")
}

export function RunFeedback({ runId, output, chat = false, onSaved }: {
  runId: string
  output: string
  chat?: boolean
  onSaved?: () => void
}) {
  const view = chat || onSaved ? "Beacon" : "Work"
  const id = useId()
  const [review, setReview] = useState<Review | null>(null)
  const [rating, setRating] = useState<Review["rating"]>(null)
  const [lesson, setLesson] = useState("")
  const [share, setShare] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const note = lesson.trim()
  const needsNote = rating === "change" || share
  const valid = rating && (!needsNote || Array.from(note).length >= 6)
  const existing = review?.rating === "useful" || review?.rating === "change"

  async function request(action: "load" | "save" | "withdraw") {
    setBusy(true)
    setError("")
    setMessage("")
    try {
      const url = (chat ? "/api/messages/" : "/api/runs/") + encodeURIComponent(runId) + "/learning"
      const withdrawing = action === "withdraw"
      if (action === "save" && (!valid || review?.stale || await fingerprint(output) !== review?.outputHash)) {
        setError(`The output has changed. Refresh ${view} before reviewing it.`)
        return
      }
      const response = await fetch(url, action === "load" ? { cache: "no-store" } : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: review?.revision,
          outputHash: review?.outputHash,
          rating: withdrawing ? "withdraw" : rating,
          lesson: withdrawing ? null : note || null,
          share: !withdrawing && share,
        }),
      })
      if (!response.ok) {
        setError(response.status === 409
          ? `This review or output changed. Refresh ${view} to see the latest version.`
          : response.status === 422
            ? "Check the note length and remove contact details or secrets before sharing."
            : response.status === 403
              ? "Only the workspace owner can review this work."
              : "Couldn’t access this review. Please try again.")
        return
      }
      const saved = await response.json()
      setShare(false)
      if (action === "load") {
        setReview(saved)
        setRating(saved.rating === "withdraw" ? null : saved.rating)
        setLesson(saved.lesson ?? "")
      } else {
        setReview(null)
        setMessage(withdrawing ? "Review withdrawn. History kept in Dock." : saved.share ? "Feedback shared with Loft." : "Private review saved.")
        onSaved?.()
      }
    } catch {
      setError(`Couldn’t verify the review. Refresh ${view} and try again.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-t border-[var(--dock-line)] pt-2 text-[13px] text-[var(--dock-ink-2)]">
      <button
        type="button"
        className="min-h-9 text-[var(--dock-ink)] underline-offset-4 hover:underline disabled:opacity-60"
        aria-expanded={!!review}
        aria-controls={id}
        disabled={busy}
        onClick={() => {
          if (!review) return void request("load")
          setReview(null)
          setError("")
          setShare(false)
        }}
      >
        {review ? "Close review" : busy ? "Loading review…" : chat ? "Review this reply" : "Review this output"}
      </button>
      <span role="status" className="ml-2">{message}</span>
      <div id={id}>
        {review && (
          <fieldset disabled={busy} className="min-w-0 space-y-3 py-2">
            <legend className="font-medium text-[var(--dock-ink)]">Was this useful?</legend>
            {review.stale ? (
              <p>The output changed since your review. You can withdraw the old review.</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-x-5">
                  {(["useful", "change"] as const).map(value => (
                    <label key={value} className="flex min-h-9 items-center gap-2">
                      <input type="radio" name={id} checked={rating === value}
                        onChange={() => setRating(value)} />
                      {value === "useful" ? "Useful" : "Needs changes"}
                    </label>
                  ))}
                </div>
                <label className="block">
                  What should happen next time? {needsNote ? "(6–500 characters)" : "(optional)"}
                  <textarea rows={2} maxLength={500} required={needsNote}
                    className="dock-entry-input mt-1 resize-y text-[var(--dock-ink)]"
                    value={lesson} onChange={e => setLesson(e.target.value)} />
                </label>
                {review.share && <p>Your previous note is shared. Saving privately stops future use.</p>}
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={share} onChange={e => setShare(e.target.checked)} />
                  Let Loft and Beacon use my rating and note to evaluate work in this workspace. No model training.
                </label>
                <button type="button" className="dock-action" disabled={!valid} onClick={() => void request("save")}>
                  {share ? "Save and share note" : "Save privately"}
                </button>
              </>
            )}
            {existing && (
              <button type="button" className="min-h-9 px-3 underline underline-offset-4"
                onClick={() => void request("withdraw")}>
                Withdraw review
              </button>
            )}
          </fieldset>
        )}
      </div>
      {error && <p role="alert" className="py-2 text-[var(--dock-ink)]">{error}</p>}
    </div>
  )
}
