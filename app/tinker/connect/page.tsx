"use client"
import {useState} from "react"

export default function Connect(){
  const [link,setLink]=useState("")
  const [message,setMessage]=useState("")
  const [busy,setBusy]=useState(false)
  async function send(code?:string){
    setBusy(true)
    setMessage("")
    try{
      const res=await fetch("/tinker/agency",{method:"POST",headers:{"Content-Type":"application/json","x-tinker":"1"},
        body:JSON.stringify({action:code?"link":"connect",code})})
      const data=await res.json()
      if(!res.ok)throw Error(data.error)
      setLink(data.url||"")
      setMessage(data.url?"Authorize @"+data.handle+" in Agency, then paste the full return code below.":"Connected to @"+data.handle+". You can return to Tinker.")
    }catch(err){setMessage(err instanceof Error?err.message:"Connection failed.")}
    finally{setBusy(false)}
  }
  return <main className="mx-auto max-w-lg space-y-5 p-8 pt-24">
    <h1 className="text-2xl font-semibold">Connect Agency to Dock</h1>
    <p>Grant the workspace owner access to read and publish agents. Tinker publishes private snapshots only. Agency may require you to reconnect after seven days.</p>
    <button disabled={busy} className="underline" onClick={()=>send()}>{link?"Restart sign-in":"Start Agency sign-in"}</button>
    <p role="status">{message}</p>
    {link&&<form className="space-y-4" onSubmit={e=>{e.preventDefault();const form=e.currentTarget;const code=String(new FormData(form).get("code")).trim();form.reset();if(code)void send(code)}}>
      <a className="underline" href={link} target="_blank" rel="noreferrer">Open Agency ↗</a>
      <input required name="code" type="password" autoComplete="off" placeholder="Agency return code" className="block w-full rounded-lg border p-3"/>
      <button className="rounded-lg bg-emerald-800 px-4 py-2 text-white" disabled={busy}>Connect publisher</button>
    </form>}
    <a href="/assistant" className="block underline">Back to Dock</a>
  </main>
}
