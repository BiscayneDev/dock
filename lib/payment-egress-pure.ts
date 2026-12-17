// Inspection only. Never forward a challenge, credential, seller message or recipient to a model.
import { createHash } from "node:crypto"
import { decodeX402Challenge } from "./buoy-tools-pure.ts"

const MAINNET = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
const DEVNET = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
const MAX_HEADER = 16_384

function decode(text: string) {
  const bytes = Buffer.from(text, "base64url")
  if (!text || bytes.toString("base64url") !== text) throw Error("Invalid base64url")
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
}

// Accept one quoted, exact Solana USDC charge of the form emitted by Shipyard Inference.
// Unknown, malformed or mixed offers fail closed. Only the issuer can authenticate the quote.
function inspectMpp(header: string, url: URL, body: string) {
  if (!/^Payment /i.test(header)) return null
  const fields: Record<string, string> = Object.create(null)
  const param = /[ \t]*([a-zA-Z]+)[ \t]*=[ \t]*"((?:[^"\\\x00-\x1f]|\\["\\])*)"[ \t]*(,|$)/y
  let i = 8
  while (i < header.length) {
    param.lastIndex = i
    const match = param.exec(header)
    if (!match || (match[3] && param.lastIndex === header.length)) return null
    const key = match[1].toLowerCase()
    if (key in fields) return null
    fields[key] = match[2].replace(/\\(["\\])/g, "$1")
    i = param.lastIndex
  }
  if (!fields.id || fields.realm !== url.hostname || fields.method !== "solana" ||
    fields.intent !== "charge" || !(Date.parse(fields.expires) > Date.now()) ||
    ("header" in fields && fields.header.toLowerCase() !== "payment-authorization")) return null
  if ("digest" in fields && fields.digest !== "sha-256=:" + createHash("sha256").update(body).digest("base64") + ":") return null
  if ("opaque" in fields && decode(fields.opaque).resource !== url.pathname) return null
  const {amount, currency, recipient, methodDetails} = decode(fields.request)
  const {network, decimals, tokenProgram} = methodDetails
  if (Object.keys(methodDetails).some(k => !["network", "decimals", "tokenProgram", "recentBlockhash"].includes(k)) ||
    decimals !== 6 || tokenProgram !== TOKEN_PROGRAM ||
    typeof recipient !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(recipient) ||
    (network !== "mainnet" && network !== "devnet") ||
    currency !== (network === "mainnet" ? MAINNET : DEVNET)) return null
  return quote("mpp", network, amount)
}

function quote(protocol: "mpp" | "x402", network: string, amountRaw: unknown) {
  if (typeof amountRaw !== "string" || !/^[1-9]\d{0,14}$/.test(amountRaw)) return null
  return { protocol, network, amountRaw, amountUsdc: Number(amountRaw) / 1_000_000 }
}

export function inspectPaymentQuote(input: { headers: Headers; bodyText: string; url: string; requestBody?: string }) {
  try {
    const auth = input.headers.get("www-authenticate")
    if (auth !== null) return auth.length <= MAX_HEADER ? inspectMpp(auth, new URL(input.url), input.requestBody ?? "") : null
    const header = input.headers.get("payment-required")
    if (header !== null && (!header || header.length > MAX_HEADER)) return null
    const offer = decodeX402Challenge({ paymentRequiredHeader: header, bodyText: header ? "" : input.bodyText })
    if (!offer || !offer.network || !["exact", "x402-solana"].includes(offer.scheme ?? "")) return null
    // Legacy Buoy listings can omit asset. Never surface arbitrary network or currency strings.
    const assets: Record<string, string> = {
      "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      "solana-mainnet": MAINNET, "solana-devnet": DEVNET,
      "mainnet-beta": MAINNET, devnet: DEVNET,
      "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": MAINNET, "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": DEVNET,
    }
    if (!Object.hasOwn(assets, offer.network)) return null
    const asset = offer.asset?.startsWith("0x") ? offer.asset.toLowerCase() : offer.asset
    if (asset !== null && asset !== "USDC" && asset !== assets[offer.network]) return null
    return quote("x402", offer.network, offer.amountRaw)
  } catch {
    return null
  }
}
