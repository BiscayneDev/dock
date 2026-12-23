import { timingSafeEqual } from "node:crypto"

export function authorized(request: Request): boolean | "unconfigured" {
  const secret = process.env.CRON_SECRET
  if (!secret) return "unconfigured"
  const header = request.headers.get("authorization") ?? ""
  const expected = `Bearer ${secret}`
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
