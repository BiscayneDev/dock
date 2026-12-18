"use client"

import { useEffect, useRef, useState } from "react"
import { ChevronDown } from "lucide-react"
import s from "@/app/landing.module.css"

const work = [
  {
    team: "Strategy",
    subject: "Where should we focus next quarter?",
    answer: "Three of our five largest customers asked for the same integration. I’d move it ahead of the dashboard redesign. The planning memo shows what we’d delay and which renewals depend on it.",
  },
  {
    team: "Product",
    subject: "Build a working prototype",
    answer: "The new booking page is ready to try. Customers can now reschedule without calling support. Open the preview in Inbox and leave a note on anything you’d change.",
  },
  {
    team: "Operations",
    subject: "Flag delivery risks every Monday",
    answer: "Two orders are at risk this week. Both rely on the same supplier. I’ve drafted a revised delivery schedule and a note for each customer for you to review.",
  },
  {
    team: "People",
    subject: "Prepare for the next round of interviews",
    answer: "The first round covered technical depth. We still need evidence of how candidates lead through a setback. I’ve added a scenario and a scoring guide to the interview plan.",
  },
]

const HOLD_MS = 12_000
const TICK_MS = 5_400

export function SwarmShowcase() {
  const [open, setOpen] = useState(0)
  const holdUntil = useRef(0)

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const id = setInterval(() => {
      if (Date.now() < holdUntil.current) return
      setOpen((i) => ((i + 1) % work.length))
    }, TICK_MS)
    return () => clearInterval(id)
  }, [])

  const toggle = (i: number) => (e: React.MouseEvent) => {
    e.preventDefault()
    holdUntil.current = Date.now() + HOLD_MS
    setOpen((cur) => (cur === i ? -1 : i))
  }

  return <section id="example" className={s.demo}>
    <div className={s.split}>
      <div>
        <p className={s.label}>Inside Dock</p>
        <h2>You set<br/><em>the direction.</em></h2>
        <p>Tell Chief, your AI chief of staff, what you want to accomplish. Chief coordinates specialist agents across your company and brings the work back to one Inbox.</p>
        <p>Review a draft, challenge a recommendation or give the go-ahead. You decide where to step in.</p>
      </div>
      <div className={s.sheet} aria-label="Inbox examples">
        <div className={s.chrome}><strong>Inbox</strong>Illustrative examples</div>
        {work.map(({team, subject, answer}, i) =>
          <details key={team} name="dock-inbox" open={open === i}>
            <summary onClick={toggle(i)}>
              <span><small>{team}</small>{subject}</span>
              <ChevronDown size={18} aria-hidden="true"/>
            </summary>
            <p><strong>Chief</strong> {answer}</p>
          </details>
        )}
      </div>
    </div>
  </section>
}
