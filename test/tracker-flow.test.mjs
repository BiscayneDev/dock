import test from "node:test"
import assert from "node:assert/strict"
import { key } from "../lib/tinker/stable-id.ts"
import { actionDocument, actionRows } from "../lib/tinker/actions.ts"
import {
  repoNames,
  applyVerdict,
  propose,
  githubLine,
} from "../lib/tinker/flow.ts"
import {
  writeProgress,
  decideTracker,
  syncTracker,
} from "../lib/tinker/automation.ts"
import { evaluateToolPolicy } from "../lib/tool-permissions.ts"
const review = key("source"),
  workspaceId = key("workspace"),
  ownerId = key("owner"),
  canvasId = key([workspaceId, ownerId, review, "actions"].join("/")),
  toolId = key(canvasId + "/card")
const s = { workspaceId, ownerId, canvasId, toolId }
const [row] = actionRows([{ role: "org/dock", takeaway: "Measure feedback" }])
const note = "Track response rates"
test("only original GitHub projects are refreshed", () => {
  assert.deepEqual(
    repoNames(
      ["org/dock", "org/.."],
      [row, row, { project: "org/.." }, { project: "else/private" }],
    ),
    ["org/dock"],
  )
  assert.match(githubLine("a".repeat(40), "2026-12-23", 3, 1), /aaaaaaa/)
  assert.throws(() => githubLine("bad", "missing", 0, 0))
})
test("crew can add notes but only an exact human decision starts an action", () => {
  const { decision, next } = propose(s, row, note, true, "run")
  assert.equal(next.status, "Open")
  assert.equal(next.crewNote, note)
  assert.throws(() => propose(s, next, note, true, "run2"))
  assert.throws(() =>
    applyVerdict(
      s,
      { ...next, owner: "Changed" },
      decision.id,
      decision.artifact_hash,
      true,
    ),
  )
  assert.equal(
    applyVerdict(
      s,
      { ...next, github: "updated" },
      decision.id,
      decision.artifact_hash,
      true,
    ).status,
    "In progress",
  )
  assert.equal(
    applyVerdict(s, next, decision.id, decision.artifact_hash, false).status,
    "Open",
  )
  assert.equal(propose(s, row, note, false, "run").decision, undefined)
  assert.throws(() => propose(s, { ...row, status: "Done" }, note, true, "run"))
})
test("notes are denied to plan and explore tools even with an allow list", () => {
  for (const mode of ["plan", "explore"])
    assert.equal(
      evaluateToolPolicy({
        mode,
        tool: "tinker_update",
        allow: ["tinker_update"],
      }),
      "deny",
    )
  assert.equal(
    evaluateToolPolicy({ mode: "build", tool: "tinker_update" }),
    "allow",
  )
})
test("board CAS, pending decision, approval, pause and owner isolation", async () => {
  process.env.DOCK_TINKER_WORKSPACE = workspaceId
  process.env.DOCK_TINKER_QUEUE = "1"
  let board = {
    revision: 2,
    snapshot: {
      automation: { tool: toolId },
      items: [
        {
          id: toolId,
          kind: "html",
          sourceReview: review,
          html: actionDocument,
          crewRead: true,
          trackerState: JSON.stringify([row]),
        },
      ],
    },
  }
  let decision
  const db = {
    from(table) {
      const q = {
        select() {
          return this
        },
        eq() {
          return this
        },
        match(m) {
          this.scope = m
          return this
        },
        async single() {
          return {
            data:
              table === "workspaces"
                ? { owner_id: ownerId }
                : structuredClone(board),
          }
        },
        insert(d) {
          assert.equal(table, "decisions")
          decision = d
          return {}
        },
        update(d) {
          this.patch = d
          return this
        },
        maybeSingle() {
          assert.equal(this.scope.revision, board.revision)
          assert.equal(this.scope.owner_id, ownerId)
          board = this.patch
          return { data: board }
        },
      }
      return q
    },
  }
  const input = { revision: 2, note, requestStart: true, rank: 1 }
  await assert.rejects(
    writeProgress(db, { ...s, ownerId: "other" }, input, "run"),
  )
  await writeProgress(db, s, input, "run")
  assert.equal(board.revision, 3)
  assert.equal(decision.status, "pending")
  await assert.rejects(writeProgress(db, s, input, "other"))
  await decideTracker(db, s, 1, decision.id, decision.artifact_hash, true)
  assert.equal(
    JSON.parse(board.snapshot.items[0].trackerState)[0].status,
    "In progress",
  )
  await assert.rejects(
    decideTracker(db, s, 1, decision.id, decision.artifact_hash, true),
  )
  await syncTracker(db, s, "pause")
  await assert.rejects(writeProgress(db, s, { ...input, revision: 5 }, "next"))
})
