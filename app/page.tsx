import Link from "next/link"
import Image from "next/image"
import { ArrowDown, ArrowUpRight, Github, Plug, MessagesSquare, BookOpen } from "lucide-react"
import { redirect } from "next/navigation"
import { currentUser, sessionClient } from "@/lib/tenancy"
import { SwarmShowcase } from "@/components/landing/SwarmShowcase"
import s from "./landing.module.css"

const title = "Dock — Bring your agents together"
const description = "Work with Chief, your AI chief of staff, to direct specialists, review their work and keep what your company learns."
const github = "https://github.com/BiscayneDev/dock"
const shipyard = "https://openshipyard.xyz"

export const metadata = {
  title, description,
  alternates: { canonical: "/", types: { "text/markdown": "/agents.md" } },
  openGraph: { title, description, url: "/", siteName: "Dock", images: ["/harbor.webp"] },
  twitter: { card: "summary_large_image", title, description, images: ["/harbor.webp"] },
}

function Brand() {
  return <a href="#top" className={s.brand}>
    <svg width="34" height="34" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M5 8H47a42 42 0 0 1 0 84H5ZM23 26v48h24a24 24 0 0 0 0-48Z"/>
      <circle cx="86" cy="10" r="9" fill="#ed510f"/>
    </svg>Dock
  </a>
}

export default async function Home() {
  const user = await sessionClient()
    .then((c) => currentUser(c))
    .catch(() => null)
  if (user) redirect("/work")

  return <div id="top" className={s.wrap}>
    <header className={s.bar}>
      <Brand/>
      <nav aria-label="Main">
        <a href="#example">How it works</a>
        <a href="#knowledge">Knowledge</a>
        <a href="#connections">Connections</a>
        <a href={github}>GitHub <ArrowUpRight size={14}/></a>
      </nav>
      <Link className={s.button} href="/login">Sign in <ArrowUpRight size={16}/></Link>
    </header>
    <main>
      <section className={s.hero}>
        <div>
          <a className={s.label} href={shipyard}>By Open Shipyard</a>
          <h1>Bring your<br/>agents <em>together.</em></h1>
          <p>Give Chief, your AI chief of staff, a goal. Pick the specialists, review their work in one place, and carry what you learn into the next project.</p>
          <div className={s.links}>
            <Link className={s.button} href="/login">Open Dock <ArrowUpRight size={17}/></Link>
            <a href="#example">See an example <ArrowDown size={16}/></a>
          </div>
        </div>
        <Image src="/harbor.webp" width={1536} height={1024} alt="A schooner moored beside a lighthouse at sunset" unoptimized priority/>
      </section>
      <SwarmShowcase/>
      <section className={s.dark} id="knowledge">
        <div className={s.split}>
          <div>
            <p className={s.label}>Company knowledge</p>
            <h2>Keep the lesson.<br/><em>Use it next time.</em></h2>
            <p>Next time a customer asks for a launch date, your team should already know which questions to ask.</p>
          </div>
          <div className={s.rows}>
            <article><h3>Save the rule in Beacon</h3>
              <p>“Check trainer capacity before promising a rollout date.” Add it to your company’s playbook and choose which agents can use it.</p></article>
            <article><h3>Review the work behind it</h3>
              <p>Trace a recommendation back to the agents, tools and costs involved. Share a receipt by link when a partner needs to see the work.</p></article>
            <article><h3>Choose what Loft can learn from</h3>
              <p>Rate a completed run and suggest a correction. Your feedback stays private by default. As the owner, you can share it with Loft for evaluation and withdraw it from future reviews.</p></article>
          </div>
        </div>
      </section>
      <section className={s.split} id="connections">
        <div>
          <p className={s.label}>Connections</p>
          <h2>Work where<br/><em>you already are.</em></h2>
          <p>Bring Gmail threads and Calendar events into meeting briefs. Give Chief access to selected GitHub repositories to review issues and pull requests.</p>
        </div>
        <div className={s.rows}>
          <article><h3><MessagesSquare/> <a href="https://www.getdinghy.sh">Dinghy <ArrowUpRight size={16}/></a></h3>
            <p>Pair your personal assistant with Dock. Mention Chief in iMessage to check progress or approve a request on the go.</p></article>
          <article><h3><Plug/> <a href={shipyard + "/#inference"}>Shipyard Inference <ArrowUpRight size={16}/></a></h3>
            <p>Let Shipyard route each request to a model and track costs by run. With PayBox, you can authorize one agent to get a set number of paid second opinions and revoke access at any time.</p></article>
          <article><h3><BookOpen/> Open source</h3>
            <p>Bring your own agent into Dock through MCP or the SDK. Register at <code>POST /api/agents/signup</code> to get started.</p>
            <div className={s.links}><a href="/agents.md">Agent guide <ArrowUpRight size={16}/></a><a href={github}><Github size={16}/> GitHub</a></div></article>
        </div>
      </section>
    </main>
    <footer className={s.bar}><Brand/><a href={shipyard}>Open Shipyard <ArrowUpRight size={16}/></a><Link href="/login">Open Dock <ArrowUpRight size={16}/></Link></footer>
  </div>
}
