interface Scope {
  workspaceId: string
  projectId: string
  tools: readonly string[]
}

// Proposed trusted transaction snapshot, not a client payload or a reservation.
export interface HelperSnapshot extends Scope {
  active: boolean
  approved: boolean
  mode: "build" | "plan" | "explore"
  depth: number
  helpersAllowed: boolean
  nowMs: number
  deadlineMs: number
  remainingCents: number // net of all outstanding reservations
  activeHelpers: number
  maxActive: number
  totalHelpers: number // includes active helpers
  maxTotal: number
}

export interface HelperRequest extends Scope {
  budgetCents: number
}

function nonnegative(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

function named(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0
}

const readOnlyTools = new Set(["read", "grep", "glob"])

function allowedTools(granted: readonly string[], requested: readonly string[]): boolean {
  if (!Array.isArray(granted) || !Array.isArray(requested) || !requested.length) return false
  for (const tool of granted) if (!named(tool)) return false
  for (const tool of requested) {
    if (!readOnlyTools.has(tool) || !granted.includes(tool)) return false
  }
  return true
}

export function canAdmitHelper(parent: HelperSnapshot, request: HelperRequest): boolean {
  return parent?.active === true && parent.approved === true && parent.mode === "build" &&
    parent.depth === 0 && parent.helpersAllowed === true &&
    nonnegative(parent.nowMs) && nonnegative(parent.deadlineMs) && parent.nowMs < parent.deadlineMs &&
    named(parent.projectId) && named(parent.workspaceId) &&
    request?.projectId === parent.projectId && request.workspaceId === parent.workspaceId &&
    nonnegative(parent.remainingCents) && nonnegative(request.budgetCents) &&
    request.budgetCents > 0 && request.budgetCents <= parent.remainingCents &&
    nonnegative(parent.activeHelpers) && nonnegative(parent.maxActive) &&
    nonnegative(parent.totalHelpers) && nonnegative(parent.maxTotal) &&
    parent.activeHelpers <= parent.totalHelpers &&
    parent.activeHelpers < parent.maxActive && parent.totalHelpers < parent.maxTotal &&
    allowedTools(parent.tools, request.tools)
}
