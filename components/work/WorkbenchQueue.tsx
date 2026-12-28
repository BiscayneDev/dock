"use client"

import {useState} from "react"
import {Search} from "lucide-react"
import {workbenchPhase,workbenchProgress,workbenchRows,type WorkbenchBrief,type WorkbenchFilter} from "@/lib/workbench"

const filters: Array<{id:WorkbenchFilter;label:string}> = [
  {id:"all",label:"All"},{id:"attention",label:"Needs attention"},{id:"active",label:"In progress"},{id:"finished",label:"Completed"},
]

export function WorkbenchQueue<T extends WorkbenchBrief>({briefs,selectedId,stale,onSelect,onRefresh}:{
  briefs: readonly T[]
  selectedId: string | null
  stale: boolean
  onSelect: (id: string) => void
  onRefresh: () => void
}) {
  const [filter,setFilter] = useState<WorkbenchFilter>("all")
  const [search,setSearch] = useState("")
  const rows = workbenchRows(briefs,filter,search)
  const selectedHidden = selectedId && !rows.some(brief=>brief.id===selectedId)
  return <aside aria-label="Recent work" className="min-w-0 self-start rounded-[10px] border border-[var(--dock-line)] bg-[var(--dock-panel)]">
    <header className="flex items-center justify-between gap-2 border-b border-[var(--dock-line)] px-3 py-3">
      <div>
        <h2 className="text-sm font-medium text-[var(--dock-ink)]">Recent work</h2>
        <p className="text-xs text-[var(--dock-ink-2)]">{briefs.length} loaded · up to 15 recent workspace briefs</p>
      </div>
      <button type="button" onClick={onRefresh} className="text-xs text-[var(--dock-ink-2)] underline underline-offset-2">Refresh</button>
    </header>
    {stale && <p role="status" className="border-b border-[var(--dock-line)] px-3 py-2 text-xs text-[var(--dock-ink-2)]">Showing last known activity.</p>}
    <div className="space-y-2 border-b border-[var(--dock-line)] p-3">
      <label className="flex min-w-0 items-center gap-2 rounded-[6px] border border-[var(--dock-line)] bg-[var(--dock-canvas)] px-2 py-1.5 focus-within:border-[var(--dock-ink)]">
        <Search size={14} aria-hidden className="shrink-0 text-[var(--dock-ink-2)]"/>
        <input aria-label="Search recent work" placeholder="Search goals or projects" value={search} onChange={e=>setSearch(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-xs text-[var(--dock-ink)] outline-none placeholder:text-[var(--dock-ink-2)]"/>
      </label>
      <div className="flex flex-wrap gap-1" aria-label="Filter recent work">
        {filters.map(({id,label})=><button key={id} type="button" aria-pressed={filter===id} onClick={()=>setFilter(id)}
          className={"rounded px-2 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 "+(filter===id?"bg-[var(--dock-selection)] text-[var(--dock-ink)]":"text-[var(--dock-ink-2)] hover:bg-[var(--dock-selection)]")}>
          {label} <span className="tabular-nums">{id==="all"?briefs.length:briefs.filter(b=>workbenchPhase(b).group===id).length}</span>
        </button>)}
      </div>
    </div>
    {selectedHidden && <p role="status" className="px-3 pt-2 text-xs text-[var(--dock-ink-2)]">Open brief is outside this filter.</p>}
    <ul className="max-h-[240px] overflow-y-auto min-[1200px]:max-h-[max(240px,calc(100dvh-570px))]">
      {rows.map(brief=>{
        const phase=workbenchPhase(brief)
        const selected=brief.id===selectedId
        return <li key={brief.id} className="border-b border-[var(--dock-line)] last:border-b-0">
          <button type="button" aria-pressed={selected} onClick={()=>onSelect(brief.id)}
            className={"block w-full border-l-2 px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] "+(selected?"border-l-[var(--dock-ink)] bg-[var(--dock-selection)]":"border-l-transparent hover:bg-[var(--dock-selection)]")}>
            <span className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--dock-ink-2)]">
              <span className="font-medium">{phase.label}</span>
              <span className="tabular-nums">{workbenchProgress(brief)}</span>
            </span>
            <span className="mt-1 block text-[13px] font-medium leading-snug text-[var(--dock-ink)] [overflow-wrap:anywhere]">{brief.goal}</span>
            {brief.projectName&&<span className="mt-1 block text-xs text-[var(--dock-ink-2)] [overflow-wrap:anywhere]">{brief.projectName}</span>}
          </button>
        </li>
      })}
      {!rows.length&&<li className="p-3 text-xs text-[var(--dock-ink-2)]">No matching work. Change the filter or search.</li>}
    </ul>
  </aside>
}
