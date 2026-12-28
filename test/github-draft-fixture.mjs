// Stateful GitHub double. Lost acknowledgments happen AFTER the simulated write.
export function draftFixture(p, fault = "", calls = [], sent = []) {
  const repo = { id: 71, full_name: p.repo }
  const fix = "b".repeat(40)
  const tree = "c".repeat(40)
  const ref = { ref: "refs/heads/" + p.branchName, object: { sha: fix } }
  const draft = {
    number: 142, html_url: "https://github.com/" + p.repo + "/pull/142",
    title: p.title, body: p.body, draft: true, state: "open", merged_at: null,
    head: { ref: p.branchName, sha: fix, repo }, base: { ref: p.baseBranch, sha: p.baseSha, repo },
  }
  let branched = fault === "existing"
  let created = fault === "prior"
  let message
  return async (url, init) => {
    const path = decodeURIComponent(url.replace("https://api.github.com/repos/" + p.repo, ""))
    const method = init.method ?? "GET"
    calls.push(method + " " + path)
    if (method === "POST") {
      const data = JSON.parse(init.body)
      sent.push(data)
      const ok = body => Response.json(body, { status: 201 })
      if (path === "/git/trees") return ok({ sha: tree })
      if (path === "/git/commits") {
        message = data.message
        return ok({ sha: fix })
      }
      if (path === "/git/refs") {
        if (fault === "collision" || branched) return Response.json({}, { status: 422 })
        branched = true
        if (fault === "lost-ref") throw Error("lost ref response")
        return ok(ref)
      }
      if (path === "/pulls") {
        created = true
        if (fault === "bad-ack") return ok({ number: 88 })
        if (fault) throw Error("lost PR response")
        return ok(draft)
      }
    }
    if (!path) return Response.json(repo)
    if (path.startsWith("/git/ref/heads/" + p.branchName + "-")) return Response.json({}, { status: 404 })
    if (path.includes(":" + p.branchName + "-")) return Response.json(fault === "legacy" ? [draft] : [])
    if (path === "/git/ref/heads/main") return Response.json({ object: { sha: p.baseSha } })
    if (path === "/git/ref/heads/" + p.branchName) return Response.json(ref, { status: branched ? 200 : 404 })
    if (path === "/git/commits/" + p.baseSha) return Response.json({ tree: { sha: "d".repeat(40) } })
    if (path === "/git/commits/" + fix) return Response.json({
      message: fault === "artifact" ? "different" : message, sha: fix,
      tree: { sha: fault === "tree" ? fix : tree }, parents: [{ sha: p.baseSha }],
    })
    if (path === "/pulls?state=all&head=" + p.repo.split("/")[0] + ":" + p.branchName + "&per_page=2") {
      if (!created || fault === "missing") return Response.json([])
      if (fault === "foreign") draft.head.repo = { ...repo, id: 72 }
      if (fault === "moved") draft.base.sha = fix
      if (fault === "head") draft.head.sha = tree
      if (fault === "published") draft.draft = false
      if (fault === "edited") draft.body = "changed"
      return Response.json(fault === "duplicate" ? [draft, draft] : [draft])
    }
    throw Error("Unexpected " + path)
  }
}
