import { createHash } from "node:crypto"
// Stable keys let a retry resume partially completed creation without replacing edits.
export function key(seed: string) {
  const h = createHash("sha256").update(seed).digest("hex")
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "a" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-")
}
