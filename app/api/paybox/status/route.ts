import { NextResponse } from "next/server"
import { assistantContext } from "@/lib/assistant-store"
import { adminClient } from "@/lib/tenancy"
import {
  listPayboxCredentials,
  payboxEnvConfigured,
  payboxNetwork,
  selectedWalletCredentialId,
  getStoredOauth,
  getSigningKey,
} from "@/lib/paybox"
import {
  listPayboxCredentialsForToken,
  loadWorkspacePayboxSecrets,
  saveWorkspacePayboxConnection,
} from "@/lib/paybox-workspace-server"
import { refreshOauth } from "@/lib/paybox-connect"

export const dynamic = "force-dynamic"

export async function GET() {
  const ctx = await assistantContext()
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 })

  const admin = adminClient()
  const wsPaybox = await loadWorkspacePayboxSecrets(admin, { workspaceId: ctx.workspaceId })

  if (wsPaybox) {
    let tokens = wsPaybox.oauth
    const expiringSoon =
      tokens.expiresAt !== undefined && tokens.expiresAt - Date.now() < 5 * 60_000
    if (tokens.refreshToken && expiringSoon) {
      try {
        tokens = await refreshOauth(tokens)
        await saveWorkspacePayboxConnection(admin, {
          workspaceId: ctx.workspaceId,
          ownerId: ctx.userId,
          oauth: tokens,
        })
      } catch {
        // Keep existing token on transient refresh error
      }
    }

    const credentials = await listPayboxCredentialsForToken(
      tokens.accessToken,
      wsPaybox.signingKey,
    )

    const wallet =
      wsPaybox.walletCredentialId ??
      credentials.find((c) => Boolean(c.address))?.id ??
      credentials[0]?.id ??
      null
    const selectedAddr =
      credentials.find((c) => c.id === wallet)?.address ?? wsPaybox.walletAddress ?? null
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

    return NextResponse.json({
      configured: true,
      inApp: true,
      hasSigningKey: Boolean(wsPaybox.signingKey),
      credentials,
      wallet,
      walletAddress: selectedAddr,
      network,
      balances,
    })
  }

  // Owner local/env fallback (never leaked to beta workspaces)
  if (!ctx.isOwner) {
    return NextResponse.json({
      configured: false,
      inApp: false,
      hasSigningKey: false,
      credentials: [],
      wallet: null,
      walletAddress: null,
      network: payboxNetwork(),
      balances: null,
    })
  }

  const inApp = (await getStoredOauth()) !== null
  const configured = payboxEnvConfigured() || inApp
  const credentials = configured ? await listPayboxCredentials() : []
  const wallet = await selectedWalletCredentialId()
  const network = payboxNetwork()

  return NextResponse.json({
    configured,
    inApp,
    hasSigningKey: Boolean(await getSigningKey()) || Boolean(process.env.PAYBOX_SIGNING_KEY),
    credentials,
    wallet,
    walletAddress: credentials.find((c) => c.id === wallet)?.address ?? null,
    network,
    balances: null,
  })
}
