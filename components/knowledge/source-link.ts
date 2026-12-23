// Pin evidence to the indexed commit so a later push cannot move the cited line.
export function sourceLink(repo: string, sha: string, path?: string, line?: number | null): string | undefined {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[a-f\d]{7,64}$/i.test(sha)) return
  if (repo.split("/").some(segment => /^\.{1,2}$/.test(segment))) return
  const root = "https://github.com/" + repo
  if (!path) return root + "/tree/" + sha
  const segments = path.split("/")
  if (segments.some(segment => !segment || /^\.{1,2}$/.test(segment))) return
  const anchor = line && Number.isSafeInteger(line) && line > 0 ? "#L" + line : ""
  return root + "/blob/" + sha + "/" + segments.map(encodeURIComponent).join("/") + anchor
}
