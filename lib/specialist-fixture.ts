// No application or production opt-in. Node's isolated test child must opt
// into each capability separately and name the disposable workspace.
export function fixtureWorkspace(capability: "enroll" | "dispatch"): string | null {
  if (process.env.NODE_TEST_CONTEXT !== "child-v8" || process.env.NODE_ENV === "production" || process.env.VERCEL) return null
  const id = capability === "enroll" ? process.env.DOCK_TEST_SPECIALIST_ENROLL : process.env.DOCK_TEST_SPECIALIST_DISPATCH
  return id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id) ? id : null
}
