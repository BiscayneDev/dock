"use strict"
globalThis.DockRouting = (() => {
  function route(task, choice, accounts, local) {
    const review = /\b(review (?:the |my |this )?(?:code|pr|pull request|diff)|audit|refactor|architect(?:ure)?|code review|explain (?:the |this )?(?:repository|repo|code))\b/i.test(task)
    const build = /\b(add|remove|update|change|redesign)\b.*\b(screen|button|prompt|widget|form|interface|page|flow|login|dashboard|modal)\b/i.test(task) || /\b(code|coding|implement|debug|pull request|pr|codebase|repo|github|commit|tests?|patch|bug|build|develop|fix|deploy|ship|feature|component|website|app|api|frontend|backend|css|tsx|swift|javascript)\b/i.test(task)
    const recurring = /\b(every (?:day|week|month|morning|monday|friday)|schedule|nightly|overnight|recurring|while i sleep|automatically every)\b/i.test(task)
    const privateOnly = /\b(offline|on.device|local only|locally|keep (?:it|this) private|stay local|private only|no cloud|on my mac only)\b/i.test(task)
    if (privateOnly || choice === "local") return {id:"local", reason:"Keep this request on your Mac."}
    if (choice !== "auto") return {id:choice, reason:"Your selection for this task."}
    if (recurring) return {id:"cloud",reason:"Scheduled work needs an always-on workspace."}
    if (review || build) {
      const preferred = review ? "claude" : "codex"
      const other = review ? "codex" : "claude"
      const id = accounts[preferred]==="account" ? preferred : accounts[other]==="account" ? other : preferred
      return {id,reason:review?"This looks like a project review.":"This task may need access to your code."}
    }
    return {id:"local",reason:local?"A good fit for a private, on-device draft.":"Connect a local model or choose a provider."}
  }
  function rank(inventory, ram, results={}) {
    // Reserve memory for macOS, the app, KV cache and other active processes.
    const limit = Math.max(0,Math.min(ram*0.54,ram-4))*1073741824
    return inventory.map(m=>{
      const fits = m.bytes>0 && m.bytes<=limit
      const test=results[m.digest||m.name]
      const score = test ? test.quality*100 + 30/(1+test.seconds/4) :
        (/instruct|chat/i.test(m.name)?10:0)+Math.min(8,m.bytes/1e9)
      return {...m,fits,test,score}
    }).sort((a,b)=>Number(b.fits)-Number(a.fits)||b.score-a.score)
  }
  function grade(text) {
    try {
      const v=JSON.parse(text)
      return Number(v.P1.score>v.P2.score)+Number(/login|sign.in|auth|access/i.test(v.P1.action))+
        Number(/copy|typo|spell|text|footer/i.test(v.P2.action))
    } catch {return 0}
  }
  return {route,rank,grade}
})()
