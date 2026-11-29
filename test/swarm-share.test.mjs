import assert from "node:assert/strict"
import test from "node:test"
import {
  PUBLIC_SHARE_PATH_RE,
  SHARE_TOKEN_RE,
  decodeShareToken,
  encodeShareToken,
  mintShareNonceHex,
  resolveActiveShareNonce,
  verifyShareNonce,
} from "../lib/swarm-share.ts"

const SAMPLE_UUID = "561e916c-f3df-4f7c-80e6-21ba186a9cf6"

test("swarm-share: encodes and decodes a canonical 38-char base64url token", () => {
  const nonce = mintShareNonceHex()
  assert.equal(nonce.length, 24)

  const token = encodeShareToken(SAMPLE_UUID, nonce)
  assert.equal(token.length, 38)
  assert.match(token, SHARE_TOKEN_RE)
  assert.match(`/s/${token}`, PUBLIC_SHARE_PATH_RE)

  const decoded = decodeShareToken(token)
  assert.deepEqual(decoded, {
    briefId: SAMPLE_UUID,
    nonceHex: nonce,
  })
})

test("swarm-share: rejects malformed, truncated, or prefix-traversal tokens", () => {
  assert.equal(decodeShareToken(""), null)
  assert.equal(decodeShareToken("short"), null)
  assert.equal(decodeShareToken("a".repeat(37)), null)
  assert.equal(decodeShareToken("a".repeat(39)), null)
  assert.equal(PUBLIC_SHARE_PATH_RE.test("/s/short"), false)
  assert.equal(PUBLIC_SHARE_PATH_RE.test(`/s/${"a".repeat(38)}/extra`), false)
})

test("swarm-share: verifyShareNonce uses constant-time comparison and rejects mismatches", () => {
  const n1 = mintShareNonceHex()
  const n2 = mintShareNonceHex()
  assert.equal(verifyShareNonce(n1, n1.toUpperCase()), true)
  assert.equal(verifyShareNonce(n1, n2), false)
  assert.equal(verifyShareNonce(n1, "not-hex"), false)
})

test("swarm-share: resolveActiveShareNonce honors chronological opt-in and revocation", () => {
  const n1 = "0102030405060708090a0b0c"
  const n2 = "aabbccddeeff001122334455"

  assert.equal(resolveActiveShareNonce([], SAMPLE_UUID), null)

  const shared = [
    {
      kind: "swarm_share",
      createdAt: "2026-11-28T10:00:00.000Z",
      data: { briefId: SAMPLE_UUID, nonce: n1, active: true },
    },
  ]
  assert.equal(resolveActiveShareNonce(shared, SAMPLE_UUID), n1)

  const revoked = [
    ...shared,
    {
      kind: "swarm_share",
      createdAt: "2026-11-28T10:05:00.000Z",
      data: { briefId: SAMPLE_UUID, active: false },
    },
  ]
  assert.equal(resolveActiveShareNonce(revoked, SAMPLE_UUID), null)

  const reshared = [
    ...revoked,
    {
      kind: "swarm_share",
      createdAt: "2026-11-28T10:10:00.000Z",
      data: { detail: { briefId: SAMPLE_UUID, nonce: n2, active: true } },
    },
  ]
  assert.equal(resolveActiveShareNonce(reshared, SAMPLE_UUID), n2)
})
