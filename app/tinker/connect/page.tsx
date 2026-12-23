"use client"

import {useEffect, useState} from "react"
import {ArrowUpRight, CheckCircle2, LockKeyhole} from "lucide-react"

type Step = "checking" | "start" | "approve" | "paste" | "connected" | "unknown"
type Result = {renewedAt?: number; expired?: boolean; connected?: boolean; handle: string; url?: string; error?: string}

async function request(action: "status" | "connect" | "link", code?: string): Promise<Result> {
  const res = await fetch("/tinker/agency", {
    method: "POST", headers: {"Content-Type":"application/json", "x-tinker":"1"},
    body: JSON.stringify({action, code}),
  })
  if (res.redirected) throw Error("Your Dock session expired. Reload this page to sign in.")
  const data = await res.json()
  if (!res.ok) throw Error(data.error || "Try again shortly.")
  return data
}

const primary = "inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-800 px-5 py-3 font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
export default function Connect(){
  const [step,setStep] = useState<Step>("checking")
  const [link,setLink] = useState("")
  const [handle,setHandle] = useState("")
  const [error,setError] = useState("")
  const [checked,setChecked]=useState<number>()
  const [busy,setBusy] = useState(false)
  useEffect(()=>{
    let active = true
    request("status").then(data=>{
      if (!active) return
      setChecked(data.renewedAt)
      if(data.expired)setError("Agency needs your approval again. Your saved releases are unchanged.")
      setHandle(data.handle)
      setStep(data.connected ? "connected" : "start")
    }).catch(err=>{
      if (active) {setError(err.message);setStep("unknown")}
    })
    return ()=>{active=false}
  },[])
  async function connect(code?:string){
    if (code && !/^\S+\.[\w-]+$/.test(code)) {
      setError("Use the full code from “Finish signing in to aex”. Enter email verification digits only on Agency.")
      return
    }
    setBusy(true)
    setError("")
    try {
      const data = await request(code ? "link" : "connect",code)
      setChecked(data.renewedAt)
      if(data.expired)setError("Agency needs your approval again. Your saved releases are unchanged.")
      setHandle(data.handle)
      setLink(data.url || "")
      setStep(data.connected ? "connected" : "approve")
    } catch(err) {
      setError(err instanceof Error ? err.message : "Connection failed.")
    } finally {setBusy(false)}
  }
  const connected = step==="connected"
  return <section className="mx-auto max-w-xl px-4 py-12 md:py-20">
    <p className="mb-4 flex items-center gap-2 text-sm text-[var(--ink-2)]"><LockKeyhole size={16}/> Tinker · Private publishing</p>
    <h1 className="mb-4 text-3xl font-semibold tracking-tight">{connected ? "Agency is connected" : "Connect Agency to Dock"}</h1>
    <div className="space-y-5 text-[15px] leading-6" aria-live="polite">
      {step==="checking" && <p>Checking your saved connection…</p>}
      {connected && <>
        <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="text-emerald-500" size={20}/> @{handle}</p>
        <p>In a Chief conversation, switch to Tinker, select a saved build and choose Try in Agency. You’ll review the snapshot before publishing privately.</p>
        {checked && <p className="text-sm text-[var(--ink-2)]">Last token refresh · {new Date(checked).toLocaleString()}</p>}
        <a className={primary} href="/assistant">Open Chief</a>
      </>}
      {step==="start" && <>
        <p>Already signed in as @{handle}? Agency still needs permission for Dock to read and publish agents. Only the workspace owner can publish from Tinker.</p>
        <button className={primary} disabled={busy} onClick={()=>connect()}>Connect @{handle}</button>
      </>}
      {link && <>
        <div className="space-y-2">
          <h2 className="font-semibold">1. Approve access in Agency</h2>
          <p>Choose Allow for Agency CLI (aex). If Agency emails you a verification code, enter it in the Agency tab and choose Allow again.</p>
          <a className={step==="approve"?primary:"inline-flex items-center gap-1 underline"} href={link} target="_blank" rel="noreferrer" onClick={()=>setStep("paste")}>Open Agency <ArrowUpRight size={16}/></a>
        </div>
        {step==="approve" ? <button className="underline" onClick={()=>setStep("paste")}>I already have the aex code</button> :
          <form className="space-y-3 border-t border-[var(--line)] pt-5" onSubmit={e=>{
            e.preventDefault()
            const form=e.currentTarget
            const code=String(new FormData(form).get("code")).trim()
            form.reset()
            if(code)void connect(code)
          }}>
            <h2 className="font-semibold">2. Copy the code from “Finish signing in to aex”</h2>
            <p>After approval, Agency shows a second, longer code. Paste that entire code here within ten minutes.</p>
            <label className="block">Agency CLI code
              <input required name="code" type="password" autoComplete="off" className="mt-2 block w-full rounded-xl border border-[var(--line-strong)] p-3"/>
            </label>
            <button className={primary} disabled={busy}>{busy?"Checking account…":"Finish connecting"}</button>
          </form>}
      </>}
      {error && <p role="alert" className="font-medium">{error}</p>}
      {step==="unknown" && <a href="/tinker/connect" className="block underline">Check connection again</a>}
      <p className="text-sm text-[var(--ink-2)]">Dock refreshes access automatically while Agency permits it. If Agency asks for approval again, reconnect here.</p>
      <div className="flex gap-5 text-sm">
        {!connected && <a href="/assistant" className="underline">Back to Dock</a>}
        {(connected || link || step==="unknown") && <button disabled={busy} className="underline" onClick={()=>connect()}>{link?"Start over":"Reconnect Agency"}</button>}
      </div>
    </div>
  </section>
}
