import { NextResponse } from "next/server"
import { payboxOwner } from "@/lib/paybox-owner"
import { adminClient } from "@/lib/tenancy"
import {
  listPayboxCredentialsForToken,
  loadWorkspacePayboxSecrets,
  updateWorkspacePayboxBundle,
} from "@/lib/paybox-workspace-server"
import { payboxApiBase, refreshOauth } from "@/lib/paybox-connect"

export const dynamic = "force-dynamic"

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } })
}

export async function GET() {
  const ctx = await payboxOwner()
  if (!ctx) return reply({ error: "Workspace owner required" }, 403)
  const admin = adminClient()
  const wsPaybox = await loadWorkspacePayboxSecrets(admin, { workspaceId: ctx.workspaceId })

  if (wsPaybox && wsPaybox.ownerId === ctx.userId) {
    let tokens = wsPaybox.oauth
    const base = payboxApiBase()
    if (!base.startsWith("https://") || tokens.resource !== base + "/mcp" || !tokens.accessToken)
      return reply({ error: "Reconnect workspace wallet" }, 409)
    const expiringSoon =
      tokens.expiresAt !== undefined && tokens.expiresAt - Date.now() < 5 * 60_000
    if (tokens.refreshToken && expiringSoon) {
      try {
        tokens = await refreshOauth(tokens)
        if (!await updateWorkspacePayboxBundle(admin, ctx.workspaceId, wsPaybox, {
          oauth: tokens, signingKey: wsPaybox.signingKey,
        })) return reply({ error: "Reload wallet" }, 409)
      } catch {
        return reply({ error: "Wallet refresh unavailable" }, 503)
      }
    }

    const credentials = await listPayboxCredentialsForToken(
      tokens.accessToken,
      undefined, wsPaybox.network,
    )

    const wallet = wsPaybox.walletCredentialId
    const matches = credentials.filter(c => c.id === wallet)
    const selected = matches.length === 1 && matches[0].address === wsPaybox.walletAddress ? matches[0] : null
    const selectedAddr = selected?.address ?? null
    const network = wsPaybox.network

    let balances: { usdc: number; sol: number } | null = null
    if (selectedAddr) {
      try {
        const web3 = await import("@solana/web3.js")
        const splToken = await import("@solana/spl-token")
        const rpc =
          network === "mainnet"
            ? "https://api.mainnet-beta.solana.com"
            : "https://api.devnet.solana.com"
        const usdcMint = new web3.PublicKey(
          network === "mainnet"
            ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
            : "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
        )
        const conn = new web3.Connection(rpc, "confirmed")
        const owner = new web3.PublicKey(selectedAddr)
        const ata = await splToken.getAssociatedTokenAddress(usdcMint, owner)
        const usdc = await splToken
          .getAccount(conn, ata)
          .then((a) => Number(a.amount) / 1_000_000)
          .catch(() => 0)
        const sol = (await conn.getBalance(owner).catch(() => 0)) / 1_000_000_000
        balances = { usdc, sol }
      } catch {
        balances = null
      }
    }

    return reply({
      configured: true,
      workspaceConnected: true,
      signerReady: Boolean(wsPaybox.signingKey?.startsWith("pbxk1.") && selected?.approvalMode === "autonomous"),
      inApp: true,
      hasSigningKey: Boolean(wsPaybox.signingKey),
      credentials,
      wallet,
      walletAddress: selectedAddr,
      network,
      balances,
    })
  }

  return reply({
    configured: false,
    workspaceConnected: false,
    signerReady: false,
    inApp: false,
    hasSigningKey: false,
    credentials: [],
    wallet: null,
    walletAddress: null,
    network: process.env.PAYBOX_NETWORK === "devnet" ? "devnet" : "mainnet",
    balances: null,
  })
}
