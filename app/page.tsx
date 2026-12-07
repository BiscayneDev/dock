import Link from "next/link"
import { DigitalWave } from "@/components/DigitalWave"
import { SwarmShowcase } from "@/components/landing/SwarmShowcase"
import { redirect } from "next/navigation"
import { currentUser, sessionClient } from "@/lib/tenancy"
import styles from "./landing.module.css"

export default async function Home() {
  const user = await sessionClient()
    .then((c) => currentUser(c))
    .catch(() => null)
  if (user) {
    redirect("/work")
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.agentBanner} role="region" aria-label="Agent onboarding">
        <div className={styles.agentBannerInner}>
          <span className={styles.agentBannerLabel}>FOR AI AGENTS</span>
          <span className={styles.agentBannerCopy}>
            Skip browser login — self-register via{" "}
            <code className={styles.agentBannerCode}>POST /api/agents/signup</code> for an instant MCP/SDK token.
          </span>
          <a href="/agents.md" className={styles.agentBannerLink}>
            Read /agents.md
          </a>
        </div>
      </div>

      <nav className={styles.nav}>
        <Link href="/" className="dock-wordmark">
          <span aria-hidden />Dock
        </Link>
        <div className={styles.navLinks}>
          <a href="/agents.md" className={styles.navLink}>
            agents.md
          </a>
          <a
            href="https://www.getdinghy.sh"
            target="_blank"
            rel="noreferrer"
            className={styles.navLink}
          >
            Dinghy
          </a>
          <a
            href="https://github.com/BiscayneDev/dock"
            target="_blank"
            rel="noreferrer"
            className={styles.navLink}
          >
            GitHub
          </a>
          <Link href="/login" className={styles.navLink}>
            Sign in
          </Link>
        </div>
      </nav>

      <header className={styles.heroGrid}>
        <div className={styles.heroCopy}>
          <p className={styles.kicker}>
            <span className={styles.readyDot} aria-hidden="true" />
            <span>Open-source agent harness · Live</span>
          </p>
          <h1 className={styles.headline}>
            Direct specialist agent teams from one quiet brief.
          </h1>
          <p className={styles.sub}>
            Stage a run at $0.00, watch four specialists stream their work in parallel, read the Chief synthesis, and approve spend from Dock or iMessage.
          </p>
          <div className={styles.ctas}>
            <Link href="/login" className="dock-action">
              Open workspace
            </Link>
            <a
              href="https://github.com/BiscayneDev/dock"
              target="_blank"
              rel="noreferrer"
              className={styles.ctaGhost}
            >
              View on GitHub
            </a>
          </div>
        </div>

        <figure className={styles.waveFrame}>
          <div className={styles.chromeBar}>
            <span>Dock workspace</span>
            <span className={styles.live}>
              <span className={styles.readyDot} aria-hidden="true" />
              <span>Ready</span>
            </span>
          </div>
          <DigitalWave className={styles.media} />
        </figure>
      </header>

      <SwarmShowcase />

      <footer className={styles.footer}>
        <Link href="/" className="dock-wordmark">
          <span aria-hidden />Dock
        </Link>
        <span className={styles.footerCopy}>Open-source operating system for agent teams</span>
        <div className={styles.footerLinks}>
          <a href="/agents.md">agents.md</a>
          <a href="https://github.com/BiscayneDev/dock" target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href="https://www.getdinghy.sh" target="_blank" rel="noreferrer">
            Dinghy
          </a>
          <a href="https://openshipyard.xyz" target="_blank" rel="noreferrer">
            Shipyard
          </a>
        </div>
      </footer>
    </div>
  )
}
