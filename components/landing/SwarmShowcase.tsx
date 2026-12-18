"use client"

import { useState } from "react"
import { ArrowRight, Check, FileText, Users, Inbox } from "lucide-react"
import s from "@/app/landing.module.css"

const stages = [
  { name: "Brief", icon: FileText, action: "See the findings",
    intro: "Explore the request with Chief. Edit the brief and choose the specialists you need before launching the work." },
  { name: "Team", icon: Users, action: "Review the plan",
    intro: "Follow each specialist’s work as it comes in. Chief pulls the findings together and flags the decision that needs you." },
  { name: "Inbox", icon: Inbox, action: "Back to the brief",
    intro: "Open Chief’s page in Inbox, leave a note and review the revision in place. You can still read the original." },
]

export function SwarmShowcase() {
  const [step, setStep] = useState(0)
  const [revised, setRevised] = useState(false)
  const current = stages[step]
  return <section id="example" className={s.demo}>
    <div className={s.split}>
      <div>
        <p className={s.label}>Inside Dock</p>
        <h2>Can we launch<br/>at 12 clinics<br/><em>in 30 days?</em></h2>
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
            <h3>Before we commit to a date</h3>
            <p>“Our first regional customer wants all 12 clinics online next month. What can we promise without cutting staff training?”</p>
            <dl><dt>Operations</dt><dd>Check trainer availability against clinic schedules.</dd>
              <dt>Engineering</dt><dd>Verify which clinics can use the existing integration.</dd></dl>
          </> : step === 1 ? <>
            <h3>Training sets the pace.</h3>
            <p>Eight clinics can open this month. Four more need a second training window.</p>
            <dl><dt>Operations</dt><dd>Two trainers can each cover one clinic a week.</dd>
              <dt>Engineering</dt><dd>All 12 clinics use the same system. Setup takes five days and can run alongside training.</dd></dl>
          </> : <>
            <h3>Rollout plan · {revised ? "Revised" : "Original"}</h3>
            <p>{revised ? "We’ll launch eight clinics by day 30 and the final four by day 42. Each clinic goes live once its staff completes training." : "Launch in two waves over six weeks. Keep the current training schedule."}</p>
            <dl><dt>Your note</dt><dd>Give the customer dates for both waves and make the training requirement explicit.</dd></dl>
            <button className={s.revise} onClick={() => setRevised(!revised)}>{revised ? <><Check size={16}/> View original</> : "See Chief’s revision"}</button>
          </>}
        </div>
        <button className={s.next} onClick={() => setStep((step + 1) % stages.length)}>{current.action}<ArrowRight size={17}/></button>
      </div>
    </div>
  </section>
}
