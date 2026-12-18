/**
 * Agent team templates — preset configurations for common use cases.
 * Users pick a template during setup, then customize as needed.
 */

export interface AgentTemplate {
  id: string
  name: string
  emoji: string
  role: string
  accent: string
  description: string
  tags: string[]
  budget: number
  isChief?: boolean
  /** Read-only scout profile: runs are forced into explore (read-only) mode. */
  explore?: boolean
}

export interface TeamTemplate {
  id: string
  name: string
  description: string
  icon: string
  agents: AgentTemplate[]
}

export const TEAM_TEMPLATES: TeamTemplate[] = [
  {
    id: "startup",
    name: "Startup Team",
    description: "Research, build, sell, manage money — the full founding team",
    icon: "",
    agents: [
      { id: "chief", name: "Chief", emoji: "", role: "Chief of Staff", accent: "#7c3aed", description: "Coordinates everything. Delegates tasks, keeps memory sharp, makes sure nothing falls through.", tags: ["Orchestration", "Memory", "Execution"], budget: 50, isChief: true },
      { id: "researcher", name: "Scout", emoji: "", role: "Researcher", accent: "#06b6d4", description: "Monitors primary sources for market signals, competitor moves, and dated pricing intelligence.", tags: ["Research", "Analysis", "Signals"], budget: 30, explore: true },
      { id: "engineer", name: "Builder", emoji: "", role: "Engineer", accent: "#10b981", description: "Ships verified code, surgical diffs, and production infrastructure with zero stubs.", tags: ["Code", "Automation", "DevOps"], budget: 100 },
      { id: "deal-flow", name: "Deal Flow", emoji: "", role: "Business Dev", accent: "#f59e0b", description: "Sharp positioning, anti-slop copy critique, and owner-gated distribution experiments.", tags: ["Partnerships", "Outreach", "Strategy"], budget: 20 },
      { id: "designer", name: "Designer", emoji: "", role: "Product Designer", accent: "#ec4899", description: "Turns shipped code changes into high-converting, anti-slop landing pages and interactive HTML artifacts.", tags: ["Design", "Landing Pages", "UI/UX"], budget: 40 },
      { id: "treasurer", name: "Treasurer", emoji: "", role: "Finance", accent: "#ec4899", description: "Unit economics, USDC checkout rails, spend ceilings, and financial guardrails.", tags: ["Finance", "Budgets", "Reporting"], budget: 20 },
    ],
  },
  {
    id: "dev-team",
    name: "Dev Team",
    description: "Ship code faster — engineering, QA, DevOps, and docs",
    icon: "",
    agents: [
      { id: "chief", name: "Lead", emoji: "", role: "Tech Lead", accent: "#7c3aed", description: "Prioritizes work, reviews PRs, keeps the team on track.", tags: ["Planning", "Code Review", "Architecture"], budget: 50, isChief: true },
      { id: "frontend", name: "Frontend", emoji: "", role: "Frontend Dev", accent: "#06b6d4", description: "Builds editorial, accessible user interfaces and monochrome design systems.", tags: ["React", "CSS", "UI/UX"], budget: 80 },
      { id: "backend", name: "Backend", emoji: "", role: "Backend Dev", accent: "#10b981", description: "APIs, databases, tenant isolation, and server-side logic.", tags: ["APIs", "Database", "Infrastructure"], budget: 80 },
      { id: "qa", name: "QA", emoji: "", role: "QA Engineer", accent: "#f59e0b", description: "Writes regression tests, catches bugs, and enforces build gates before deploy.", tags: ["Testing", "Bugs", "Quality"], budget: 30 },
      { id: "devops", name: "DevOps", emoji: "", role: "DevOps", accent: "#ec4899", description: "CI/CD pipelines, deployments, canary monitoring, and infrastructure.", tags: ["CI/CD", "Docker", "Monitoring"], budget: 30 },
    ],
  },
  {
    id: "research",
    name: "Research Lab",
    description: "Deep research, analysis, and knowledge synthesis",
    icon: "",
    agents: [
      { id: "chief", name: "Director", emoji: "", role: "Research Director", accent: "#7c3aed", description: "Guides research direction, synthesizes findings, identifies gaps.", tags: ["Strategy", "Synthesis", "Planning"], budget: 50, isChief: true },
      { id: "analyst", name: "Analyst", emoji: "", role: "Data Analyst", accent: "#06b6d4", description: "Collects primary data, runs quantitative analyses, and models unit economics.", tags: ["Data", "Analysis", "Charts"], budget: 40 },
      { id: "scout", name: "Scout", emoji: "", role: "Field Researcher", accent: "#10b981", description: "Monitors primary sources, tracks dated benchmarks, surfaces emerging signals.", tags: ["Monitoring", "Trends", "Signals"], budget: 40, explore: true },
      { id: "writer", name: "Writer", emoji: "", role: "Technical Writer", accent: "#f59e0b", description: "Writes crisp, cited technical specifications and executive research briefs.", tags: ["Writing", "Docs", "Reports"], budget: 30 },
    ],
  },
  {
    id: "content",
    name: "Content Studio",
    description: "Create, edit, publish, and promote content",
    icon: "",
    agents: [
      { id: "chief", name: "Editor", emoji: "", role: "Editor in Chief", accent: "#7c3aed", description: "Plans content calendar, assigns topics, enforces editorial quality standards.", tags: ["Planning", "Editorial", "Quality"], budget: 40, isChief: true },
      { id: "writer", name: "Writer", emoji: "", role: "Content Writer", accent: "#06b6d4", description: "Writes sharp human-voiced articles, technical posts, and outbound copy.", tags: ["Writing", "Blog", "Social"], budget: 60 },
      { id: "designer", name: "Designer", emoji: "", role: "Creative", accent: "#10b981", description: "Enforces anti-slop typography, layout hierarchy, and WCAG visual polish.", tags: ["Design", "Graphics", "Brand"], budget: 40 },
      { id: "seo", name: "SEO", emoji: "", role: "Growth", accent: "#f59e0b", description: "Search intent research, distribution channels, and conversion experiments.", tags: ["SEO", "Analytics", "Growth"], budget: 30 },
    ],
  },
  {
    id: "custom",
    name: "Start from Scratch",
    description: "Just a chief of staff — add your own agents later",
    icon: "",
    agents: [
      { id: "chief", name: "Chief", emoji: "", role: "Chief of Staff", accent: "#7c3aed", description: "Your executive orchestrator. Coordinates tasks and keeps standards high.", tags: ["Orchestration", "General"], budget: 50, isChief: true },
    ],
  },
]
export interface AgentSchedule {
  frequency: "daily" | "weekly"
  hour: number
  dayOfWeek?: number
}

/**
 * Unified runtime profile for an agent. Derived from the team templates (and any
 * data/agents.json customization downstream) — no DB table: profiles are a view
 * over existing template data (YAGNI).
 */
export interface AgentProfile {
  key: string
  name: string
  role: string
  /** Skill tags this agent specializes in (template tags today). */
  skills: string[]
  budgetCents?: number
  mode: "plan" | "build" | "explore"
  explore?: boolean
  schedule?: AgentSchedule
}

/**
 * Map a template agent id to its unified profile. Returns null for unknown keys.
 * Chief agents run in build mode; agents flagged `explore` run read-only explore mode.
 */
export function profile(agentKey: string): AgentProfile | null {
  for (const team of TEAM_TEMPLATES) {
    const agent = team.agents.find((a) => a.id === agentKey)
    if (!agent) continue
    return {
      key: agent.id,
      name: agent.name,
      role: agent.role,
      skills: [...agent.tags],
      budgetCents: agent.budget * 100,
      mode: agent.explore ? "explore" : "build",
      ...(agent.explore ? { explore: true } : {}),
    }
  }
  return null
}

export function templateAgentExplore(agentKey: string): boolean {
  return profile(agentKey)?.explore === true
}

/** Minimal skill shape the injection helper needs (structural: no imports, stays pure). */
interface SkillLike {
  name: string
  description: string
  tags: string[]
}

/**
 * Build the system-prompt skill block for a run: the top-matched skill descriptions
 * (keyword match on the prompt) capped to 2 skills and ~400 chars total. Pure.
 */
export function skillInjectionBlock(skills: SkillLike[], prompt: string, matchQuery: (s: SkillLike[], q: string, n: number) => SkillLike[]): string | null {
  if (skills.length === 0 || !prompt.trim()) return null
  const matched = matchQuery(skills, prompt, 2)
  if (matched.length === 0) return null
  const joined = matched.map((s) => `- ${s.name}: ${s.description}`).join("\n")
  return joined.length <= 400 ? joined : `${joined.slice(0, 397)}...`
}
