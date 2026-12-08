/**
 * Worker output rules. Pure: no imports, so node --test loads it directly.
 *
 * Reasoning models (gpt-5 class) spend hidden reasoning tokens out of the same
 * output budget. At 1200 tokens the first production run spent its whole budget
 * reasoning and returned an empty answer that was recorded as "succeeded".
 */
export const WORKER_MAX_OUTPUT_TOKENS = 8000

/** A run with no text and no staged artifact delivered nothing; it must not count as success. */
export function isEmptyDeliverable(input: { output: string | null | undefined; stagedProposalCount: number }): boolean {
  const text = typeof input.output === "string" ? input.output.trim() : ""
  return text.length === 0 && !(input.stagedProposalCount > 0)
}

export const EMPTY_DELIVERABLE_ERROR =
  "empty_deliverable: the model returned no output and staged no change. Nothing was delivered."

export const NO_PROPOSAL_ERROR =
  "no_pr_staged: this was a repository fix but no draft PR was staged. Review the notes and re-run."
