"use client"

import { useState } from "react"
import { ArrowRight, Check, FileText, Users, Inbox } from "lucide-react"
import s from "@/app/landing.module.css"

const stages = [
  { name: "Brief", icon: FileText, action: "See the findings",
    intro: "You run a software company with 12 customer pilots. Ask Chief, your AI chief of staff, to work out where your team should spend its time this week." },
  { name: "Team", icon: Users, action: "Review the recommendation",
    intro: "Two agents look at the same customers from different angles. Chief sees strong usage. You recognize a pattern the numbers hide." },
  { name: "Inbox", icon: Inbox, action: "Back to the brief",
    intro: "Your experience changes the call. Leave a note in Inbox and see how Chief revises the plan." },
]

export function SwarmShowcase() {
  const [step, setStep] = useState(0)
  const [revised, setRevised] = useState(false)
  const current = stages[step]
  return <section id="example" className={s.demo}>
    <div className={s.split}>
      <div>
        <p className={s.label}>Inside Dock</p>
        <h2>Which pilots<br/>are ready<br/><em>to expand?</em></h2>
        <p>{current.intro}</p>
        <div className={s.steps} role="group" aria-label="Example stages">
          {stages.map(({ name, icon: Icon }, i) =>
            <button key={name} onClick={() => setStep(i)} aria-pressed={step === i}><Icon size={17}/>{name}</button>)}
        </div>
      </div>
      <div className={s.sheet}>
        <div className={s.chrome}><strong>Chief · {current.name}</strong> Fictional example</div>
        <div aria-live="polite" aria-atomic="true">
          {step === 0 ? <>
            <h3>Your brief to Chief</h3>
            <p>“We have room for three rollouts this month. Which customers should we approach first?”</p>
            <dl><dt>Product</dt><dd>Check which teams use the product every week.</dd>
              <dt>Customer success</dt><dd>Find out where our team still has to step in.</dd></dl>
          </> : step === 1 ? <>
            <h3>Five teams use it every week.</h3>
            <p>Atlas, Linden and Northstar lead on activity. Two smaller accounts, Grove and Cedar, use it just as often.</p>
            <dl><dt>Product</dt><dd>All five completed a project every week for a month.</dd>
              <dt>Customer success</dt><dd>Our team ran every project for Atlas and Northstar. The other three worked independently.</dd></dl>
          </> : <>
            <h3>Expansion plan · {revised ? "Revised" : "Original"}</h3>
            <p>{revised ? "Offer rollout slots to Linden, Grove and Cedar. All three finished four weeks of work on their own. Help Atlas and Northstar run their first project independently." : "Offer the three slots to Atlas, Linden and Northstar. They have the highest activity across all 12 pilots."}</p>
            <dl><dt>Your note</dt><dd>Count only projects the customer ran without us. Otherwise we’re measuring our own effort.</dd></dl>
            <button className={s.revise} onClick={() => setRevised(!revised)}>{revised ? <><Check size={16}/> View original</> : "See Chief’s revision"}</button>
          </>}
        </div>
        <button className={s.next} onClick={() => setStep((step + 1) % stages.length)}>{current.action}<ArrowRight size={17}/></button>
      </div>
    </div>
  </section>
}
