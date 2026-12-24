import Link from "next/link"
import Image from "next/image"
import { ArrowDown, ArrowUpRight, Github, Plus } from "lucide-react"
import { currentUser, sessionClient } from "@/lib/tenancy"
import { SwarmShowcase } from "@/components/landing/SwarmShowcase"
import s from "./landing.module.css"

const title = "Dock — The operating system for your company"
const description = "Run your business with AI agents and turn everyday decisions into intelligence your company owns."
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
  const cta = user ? "/work" : "/login"

  return <div id="top" className={s.wrap}>
    <header className={s.bar}>
      <Brand/>
      <nav aria-label="Main">
        <a href="#example">How it works</a>
        <a href="#connections">Connect your agents</a>
        <a href={github}>GitHub <ArrowUpRight size={14}/></a>
      </nav>
      <Link className={`${s.button} ${s.ghost}`} href={cta}>{user ? "Open Dock" : "Sign in"} <ArrowUpRight size={16}/></Link>
    </header>
    <main>
      <section className={s.hero}>
        <div>
          <a className={s.label} href={shipyard}>By Open Shipyard</a>
          <h1>Run your<br/><em>company</em><br/>from Dock.</h1>
          <p>Brief your agents, see what’s moving across projects and review decisions before work goes out. Your team keeps the context.</p>
          <div className={s.links}>
            <Link className={s.button} href={cta}>Open Dock <ArrowUpRight size={17}/></Link>
            <a href="#example">Meet Chief <ArrowDown size={16}/></a>
          </div>
          <p className={s.micro}>Open source · Web workspace · <a href={github + "/tree/main/desktop"}>Build for Mac ↗</a></p>
        </div>
        <picture>
          <source media="(min-width: 890px)" sizes="min(47vw, 692px)"
            srcSet="/paintings/passage-960.webp 960w, /paintings/passage-1280.webp 1280w, /paintings/passage-1586.webp 1586w" />
          <Image src="/harbor.webp" width={1536} height={1024} alt="" unoptimized loading="eager"/>
        </picture>
      </section>
      <SwarmShowcase/>
      <section className={s.dark} id="knowledge">
        <div className={s.split}>
          <div>
            <p className={s.label}>Company intelligence</p>
            <h2>Grow your<br/>company’s<br/><em>intelligence.</em></h2>
            <p>People move on. Models change. The judgment your company develops over years of work should stay yours.</p>
          </div>
          <div className={s.rows}>
            <article><h3>Capture what your best people notice</h3>
              <p>When you change a recommendation, record why. The exception you spotted or the tradeoff you made becomes part of the work your team can learn from.</p>
              <p className={s.note}>Reason recorded: “Renewals depend on this integration — hold the redesign.”</p></article>
            <article><h3>Put it to work across the company</h3>
              <p>Keep your company’s playbooks and skills in Beacon. Choose which agents can draw on them, so a practice that works in one department can travel across the business.</p>
              <p className={s.note}>Beacon · playbook: “How we run weekly delivery reviews”</p></article>
            <article><h3>Test what actually works</h3>
              <p>Choose which examples to share with Loft. Test a new approach against past outcomes before changing how your agents work. Your feedback stays private by default.</p>
              <p className={s.note}>Loft · trial: new intake questions vs last quarter’s outcomes</p></article>
          </div>
        </div>
      </section>
      <section className={s.split} id="connections">
        <div>
          <p className={s.label}>Open source · Connections</p>
          <h2>Your tools.<br/>Your agents.<br/><em>Your rules.</em></h2>
          <p>Bring the agents you already use into Dock. Decide what each can see, what it can do on its own and what needs your approval.</p>
          <Link className={s.button} href={cta}>Open Dock <ArrowUpRight size={17}/></Link>
          <p className={s.micro}>Paired with <a href="https://www.getdinghy.sh">Dinghy</a> on iMessage, run on <a href={shipyard + "/#inference"}>Shipyard Inference</a>.</p>
        </div>
        <div className={s.rows}>
          <details open>
            <summary>Give agents the context they need <Plus size={18}/></summary>
            <p>Connect Gmail and Calendar for meeting briefs, or select the GitHub repositories Chief can review. Bring your own agents into the same workspace through <a href="/agents.md">MCP or the SDK</a>.</p>
          </details>
          <details>
            <summary>Delegate recurring work <Plus size={18}/></summary>
            <p>Set a schedule for work you repeat, from daily briefings to weekly project reviews. Check the results in Dock.</p>
          </details>
          <details>
            <summary>Set limits once <Plus size={18}/></summary>
            <p>Set a budget for each brief and track usage through <a href={shipyard + "/#inference"}>Shipyard Inference</a>. With PayBox, you can authorize a specific agent to get a limited number of paid second opinions.</p>
          </details>
          <details>
            <summary>Stay in control from anywhere <Plus size={18}/></summary>
            <p>Review work in Inbox or pair Dock with <a href="https://www.getdinghy.sh">Dinghy</a>, your personal assistant. Text Chief in iMessage for an update or approve a request on the go.</p>
          </details>
        </div>
      </section>
    </main>
    <footer className={s.bar}>
      <Brand/>
      <a href={shipyard}>Open Shipyard <ArrowUpRight size={16}/></a>
      <a href="/agents.md">Connect an agent <ArrowUpRight size={16}/></a>
      <a href={github}><Github size={16}/> Open source</a>
    </footer>
  </div>
}
