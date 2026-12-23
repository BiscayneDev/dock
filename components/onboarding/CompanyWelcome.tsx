import { useEffect, useRef, useState } from "react"
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Moon, Sun } from "lucide-react"
import { companyGuide } from "@/lib/company-guide"
import styles from "./CompanyWelcome.module.css"

interface WelcomeProps {
  loaded: boolean
  busy: boolean
  error: string | null
  chiefName: string
  onNameChange: (name: string) => void
  onStart: () => void
  onGuided: () => void
}

export function CompanyWelcome({ loaded, busy, error, chiefName, onNameChange, onStart, onGuided }: WelcomeProps) {
  const [guide, setGuide] = useState(false)
  const [night, setNight] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const first = useRef(true)
  useEffect(() => {
    if (!first.current) heading.current?.focus()
    first.current = false
  }, [guide])
  const switchScene = () => setNight(current => !current)

  return (
    <main className={styles.stage} data-night={night} data-guide={guide}>
      <div className={styles.scenery} aria-hidden="true" />
      <section className={styles.content} key={guide ? "guide" : "welcome"}>
        {!guide ? (
          <>
            <div className={styles.brand}>
              <svg aria-hidden="true" viewBox="0 0 48 48" width="35" height="35" fill="currentColor">
                <path d="M27 2 4 33q10-4 20-3zM31 11l13 22-16-3zM2 37q18-7 44 0L36 43H11z" />
              </svg>
              Dock
            </div>
            <h1 ref={heading} tabIndex={-1}>Welcome<br /><em>aboard.</em></h1>
            <p className={styles.intro}>Bring a project and a question. Your Chief of Staff will assemble the right AI crew.</p>
            <div className={styles.actions}>
              <button className={styles.primary} disabled={!loaded} onClick={() => setGuide(true)}>
                Get started <ArrowRight size={17} aria-hidden />
              </button>
              <button disabled={!loaded} onClick={onGuided}>Detailed setup</button>
            </div>
          </>
        ) : (
          <form onSubmit={e => { e.preventDefault(); onStart() }}>
            <button className={styles.back} type="button" disabled={busy} onClick={() => setGuide(false)}>
              <ArrowLeft size={15} aria-hidden /> Back
            </button>
            <h1 ref={heading} tabIndex={-1}>How <em>Dock</em> works</h1>
            <ol className={styles.guide}>
              {companyGuide.map(step => (
                <li key={step.title}><strong>{step.title}</strong><p>{step.text}</p></li>
              ))}
            </ol>
            <label className={styles.field}>
              Chief of Staff name
              <input value={chiefName} onChange={e => onNameChange(e.target.value)} maxLength={24} required disabled={busy} />
            </label>
            <button className={styles.primary} disabled={busy || !chiefName.trim()}>
              {busy ? "Opening projects…" : "Create Chief and open projects"} <ArrowRight size={17} aria-hidden />
            </button>
          </form>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </section>
      <footer className={styles.footer}>
        <div className={styles.switcher}>
          <button aria-label="Previous background" onClick={switchScene}><ChevronLeft size={16} aria-hidden /></button>
          <span aria-live="polite">
            {night ? <Moon size={15} aria-hidden /> : <Sun size={15} aria-hidden />}
            {night ? "Blue hour" : "Golden hour"}
          </span>
          <button aria-label="Next background" onClick={switchScene}><ChevronRight size={16} aria-hidden /></button>
        </div>
      </footer>
    </main>
  )
}
