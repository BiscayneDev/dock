"use client"

import { useState } from "react"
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

export function SwarmShowcase() {
  const [open, setOpen] = useState(0)
  const toggle = (i: number) => (e: React.MouseEvent) => {
    e.preventDefault()
    setOpen((cur) => (cur === i ? -1 : i))
  }

  return <section id="example" className={s.demo}>
    <div className={s.split}>
      <div>
        <p className={s.label}>Inside Dock</p>
        <h2>Start with<br/><em>a question.</em></h2>
        <p>Ask Chief, your AI chief of staff, for a second opinion. Compare options, write a first draft or work through a decision together.</p>
        <p>Ready to delegate? Ask Chief for a team proposal. Review approvals in the conversation or in Inbox.</p>
      </div>
      <div className={s.sheet} aria-label="Chief examples">
        <div className={s.chrome}><strong>Ask Chief</strong>Illustrative examples</div>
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
