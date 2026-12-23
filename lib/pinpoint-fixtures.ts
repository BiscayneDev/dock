import { createHash } from "node:crypto"
import { pinpointScenario, type GithubPrProposal } from "./github-proposals.ts"

export const hash = (text: string) => createHash("sha256").update(text).digest("hex")

// Compare GitHub's immutable tree to the exact owner-approved files. No
// branch checkouts, package scripts, repository credentials or history in the VM.
export async function fixtures(
  proposal: GithubPrProposal,
  base: string,
  fix: string,
  token: string,
  send = fetch,
) {
  const spec = pinpointScenario(proposal)
  if (!spec || base === fix || ![base, fix].every((s) => /^[a-f0-9]{40}$/.test(s))) return null
  const read = async (path: string) => {
    const response = await send("https://api.github.com/repos/" + proposal.repo + "/" + path, {
      headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(12000),
      redirect: "error",
      cache: "no-store",
    })
    if (!response.ok) throw Error("github_unavailable")
    return response.json()
  }
  const commit = await read("commits/" + fix)
  if (
    commit.sha !== fix ||
    commit.parents?.length !== 1 ||
    commit.parents[0].sha !== base ||
    !Array.isArray(commit.files) ||
    commit.files.length > proposal.files.length
  )
    return null
  const approved = new Map(proposal.files.map((f) => [f.path, f.content]))
  const changed = new Set<string>()
  for (const file of commit.files) {
    const content = approved.get(file.filename)
    if (content === undefined || !["added", "modified"].includes(file.status)) return null
    // Git object ID as returned by GitHub's Git data API.
    const blob = createHash("sha1")
      .update("blob " + Buffer.byteLength(content) + "\0")
      .update(content)
      .digest("hex")
    if (blob !== file.sha) return null
    changed.add(file.filename)
  }
  if (
    !changed.has(spec.scenario) ||
    !spec.sources.some((p) => changed.has(p)) ||
    [...changed].some((p) => /\.[cm]?[jt]s$/.test(p) && p !== spec.scenario && !spec.sources.includes(p))
  )
    return null
  const before: Record<string, string> = { [spec.scenario]: approved.get(spec.scenario)! }
  const after = { ...before }
  await Promise.all(
    spec.sources.map(async (path) => {
      const file = await read("contents/" + path + "?ref=" + base)
      if (file.type !== "file" || file.encoding !== "base64" || file.size > 256000)
        throw Error("unsupported_source")
      before[path] = Buffer.from(file.content, "base64").toString("utf8")
      after[path] = changed.has(path) ? approved.get(path)! : before[path]
    }),
  )
  const patchHash = hash(
    JSON.stringify(commit.files.map((f: { filename: string; sha: string }) => [f.filename, f.sha])),
  )
  return { before, after, spec, patchHash }
}
