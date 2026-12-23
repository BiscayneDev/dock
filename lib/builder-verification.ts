// Same closed contract for MCP discovery, ingestion and Beacon reads.
const commit = /^[a-f0-9]{40}$/
const digest = /^[a-f0-9]{64}$/
const fields = {
  repo: /^[\w-]{1,39}\/[\w-][\w.-]{0,99}$/,
  base: commit,
  fix: commit,
  scenario: /^(?:[\w-][\w.-]*\/){0,12}[\w-][\w.-]*\.mjs$/,
  fn: /^[a-zA-Z_$][\w$]{0,79}$/,
  summary: /^[A-Za-z][A-Za-z0-9 ,.'()-]{4,119}$/,
  scenarioHash: digest,
  patchHash: digest,
}
const phase = (exit: number) => ({
  type: "object",
  additionalProperties: false,
  required: ["exit", "traced"],
  properties: { exit: { const: exit }, traced: { const: true } },
})
export const verificationInput = {
  type: "object",
  additionalProperties: false,
  required: [...Object.keys(fields), "before", "after", "toolVersion"],
  properties: {
    ...Object.fromEntries(
      Object.entries(fields).map(([key, re]) => [
        key,
        { type: "string", maxLength: 200, pattern: re.source },
      ]),
    ),
    toolVersion: { const: "2.0.0" },
    before: phase(1),
    after: phase(0),
  },
}

function validPhase(value: unknown, exit: number) {
  return (
    !!value &&
    typeof value === "object" &&
    Object.keys(value).length === 2 &&
    "exit" in value &&
    value.exit === exit &&
    "traced" in value &&
    value.traced === true
  )
}

export function sanitizeVerification(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (
    Object.keys(v).length !== verificationInput.required.length ||
    !verificationInput.required.every((key) => Object.hasOwn(v, key)) ||
    v.toolVersion !== "2.0.0" ||
    v.base === v.fix ||
    !validPhase(v.before, 1) ||
    !validPhase(v.after, 0)
  )
    return null
  for (const [key, pattern] of Object.entries(fields)) {
    const s = v[key]
    if (typeof s !== "string" || s.length > 200 || !pattern.test(s)) return null
  }
  return v as Record<keyof typeof fields | "toolVersion", string> & {
    before: { exit: 1; traced: true }
    after: { exit: 0; traced: true }
  }
}
