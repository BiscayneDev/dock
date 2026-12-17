"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ArrowUpRight, Check, ChevronRight, Github, MessagesSquare, Moon, Sailboat, WalletCards, X } from "lucide-react"

function GoogleMark() {
  return <svg viewBox="0 0 24 24" width="22" height="22" fill="none" strokeWidth="4.2">
    <path stroke="#4285f4" d="M12 12h9q0 5-3.6 7.4"/>
    <path stroke="#34a853" d="M17.6 19.2A9 9 0 0 1 4 16"/>
    <path stroke="#fbbc05" d="M4 16a9 9 0 0 1 0-8"/>
    <path stroke="#ea4335" d="M4 8a9 9 0 0 1 14-2.7"/>
  </svg>
}

const apps = {
  google: { name: "Google Workspace", icon: GoogleMark, color: "#fff", ink: "#222",
    summary: "Bring Gmail and Calendar into your briefings.",
    detail: "Choose a Google account and review access to mail and calendar events. Dock uses them to summarize threads and prepare for meetings." },
  github: { name: "GitHub", icon: Github, color: "#29292f", ink: "#fafafa",
    summary: "Review code, issues and pull requests.",
    detail: "Choose an account and review repository access on GitHub. For specific repositories, use a fine-grained token instead." },
  dinghy: { name: "Dinghy", icon: MessagesSquare, color: "#153529", ink: "#81e7ac",
    summary: "Get updates and respond to requests in iMessage.",
    detail: "Create a one-time link, then open it on the phone you use with Dinghy. You’ll choose how long to allow access." },
  shipyard: { name: "Shipyard Inference", icon: Sailboat, color: "#143339", ink: "#86e2ef",
    summary: "Run your agents with your Shipyard account.",
    detail: "Review model access and the spending limit on Shipyard before allowing this workspace to use your account." },
  paybox: { name: "PayBox", icon: WalletCards, color: "#c8f4a6", ink: "#18351a",
    summary: "Give agents a limit for second opinions.",
    detail: "Use your passkey to choose a Solana wallet in PayBox. Dock can then show your wallet and balance here." },
  commerce: { name: "MoonPay Commerce", icon: Moon, color: "#352753", ink: "#cfb1ff",
    summary: "Accept customer payments with payment links.",
    detail: "Choose where to receive USDC and add your Commerce credentials. Review the receiving addresses before saving." },
}

type App = keyof typeof apps
type Props = {
  app: App
  connected?: boolean
  account?: string | null
  error: string | null
  notice?: string | null
  reload: () => Promise<void>
  reset: () => void
  children: ReactNode
}

export function ContinueLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} className="dock-continue">{children}<ArrowUpRight size={16} aria-hidden /></a>
}

export default function ConnectionRow({ app, connected, account, error, notice, reload, reset, children }: Props) {
  const { name, icon: Icon, color, ink, summary, detail } = apps[app]
  const title = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const mark = <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl" style={{background: color, color: ink}}>
    <Icon size={22} strokeWidth={1.8} />
  </span>

  useEffect(() => {
    const url = new URL(window.location.href)
    const flag = url.searchParams.get(app)
    const callback = flag === "connected" || flag === "error"
    if (!callback && url.searchParams.get("connect") !== app && url.hash !== "#" + app) return
    if (callback) {
      const reason = url.searchParams.get("reason")
      setResult(flag === "connected" ? flag :
        reason === "denied" || reason === "access_denied" ? "Access declined. You can try again whenever you’re ready." :
        reason === "session_expired" || reason === "state_expired" ? "Your sign-in expired. Start again to connect." :
        "Setup didn’t finish. Check your account and try again.")
    }
    setOpen(true)
    url.searchParams.delete("connect")
    if (callback) {
      url.searchParams.delete(app)
      url.searchParams.delete("reason")
    }
    if (url.hash === "#" + app) url.hash = ""
    window.history.replaceState(null, "", url)
  }, [app])

  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])

  const action = connected ? "Manage" : connected === false ? "Connect" : error ? "Review" : "Checking…"
  return (
    <div>
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-label={action + " " + name}
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3.5 px-4 py-4 text-left transition-colors hover:bg-[var(--dock-selection)] focus-visible:outline-offset-[-3px] sm:px-5">
        {mark}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-[14px] font-medium">
            {name}
            {connected && <span className="inline-flex items-center gap-1 text-[11px] text-[var(--dock-ready)]"><Check size={13}/>Connected</span>}
          </span>
          <span className="mt-0.5 block text-[13px] leading-5 text-[var(--dock-ink-2)] [overflow-wrap:anywhere]">{connected && account ? account : summary}</span>
        </span>
        <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--dock-line-2)] px-3 py-1.5 text-xs font-medium">
          {action}{connected && <ChevronRight size={13}/>}
        </span>
      </button>
      <dialog ref={dialog} aria-labelledby={title} className="dock-connect"
        onClose={() => { setOpen(false); setResult(null); reset(); trigger.current?.focus({ preventScroll: true }) }}>
        {open && <>
          <div className="flex items-center gap-2.5">
            <span className="size-10 rounded-xl bg-cover" style={{backgroundImage:"url(/icon-192.svg)"}} aria-hidden />
            <span className="w-8 border-t-2 border-dotted border-[var(--dock-line-2)]" aria-hidden />
            {mark}
            <button type="button" aria-label="Close" onClick={() => dialog.current?.close()}
              className="ml-auto grid size-10 place-items-center rounded-full text-[var(--dock-ink-2)] hover:bg-[var(--dock-selection)]"><X size={19}/></button>
          </div>
          <h2 id={title} className="mt-5 text-[22px] font-medium tracking-tight">{connected === false ? "Connect " : ""}{name}</h2>
          {connected === false && <p className="mt-2 text-[14px] leading-[1.55] text-[var(--dock-ink-2)]">{detail}</p>}
          {connected === undefined && !error && <p role="status">Checking connection…</p>}
          {result && result !== "connected" && !notice && <p role="alert">{result}</p>}
          {result === "connected" && connected === false && !notice && <p role="alert">Dock couldn’t verify the connection. Try connecting again.</p>}
          {notice || (result === "connected" && connected) ? <p role="status">{notice || name + " connected to this workspace."}</p> : null}
          {error && <p role="alert">{error}</p>}
          {error && connected === undefined && <button className="mt-3 underline" type="button" disabled={retrying}
            onClick={async () => { setRetrying(true); try { await reload() } finally { setRetrying(false) } }}>
            {retrying ? "Checking…" : "Check again"}
          </button>}
          <div className="mt-5 space-y-4">{children}</div>
        </>}
      </dialog>
    </div>
  )
}
