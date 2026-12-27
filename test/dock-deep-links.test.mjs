import { test } from "node:test"
import assert from "node:assert/strict"
import {
  clipTextWithLink,
  decisionInboxKey,
  deepLinkNeedsAllFilter,
  dockBriefDeepLink,
  dockRunDeepLink,
  dockDecisionDeepLink,
  dockWarRoomDeepLink,
  pinDeepLinkedItem,
  readDeepLinkId,
} from "../lib/dock-deep-links.ts"

const ID = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"

test("readDeepLinkId accepts UUIDs only", () => {
  assert.equal(readDeepLinkId(ID), ID)
  assert.equal(readDeepLinkId(` ${ID.toUpperCase()} `), ID)
  assert.equal(readDeepLinkId("abc"), null)
  assert.equal(readDeepLinkId("<script>"), null)
  assert.equal(readDeepLinkId(null), null)
})

test("decision and brief links degrade to the bare surface", () => {
  assert.equal(dockDecisionDeepLink("https://x.app/", ID), `https://x.app/inbox?d=${ID}`)
  assert.equal(dockDecisionDeepLink("https://x.app", "nope"), "https://x.app/inbox")
  assert.equal(dockDecisionDeepLink(null, ID), `https://dock-harness.vercel.app/inbox?d=${ID}`)
  assert.equal(dockBriefDeepLink("https://x.app", ID), `https://x.app/work?brief=${ID}`)
  assert.equal(dockBriefDeepLink("https://x.app", undefined), "https://x.app/work")
})

test("war room link encodes the project name", () => {
  assert.equal(dockWarRoomDeepLink("https://x.app", "dock harness"), "https://x.app/projects/dock%20harness")
  assert.equal(dockWarRoomDeepLink("https://x.app", "  "), null)
})

test("pinDeepLinkedItem moves target to front, stable otherwise", () => {
  const K = decisionInboxKey(ID)
  assert.equal(K, `decision:${ID}`)
  assert.equal(decisionInboxKey(null), null)
  const items = [{ key: "run:a" }, { key: "decision:b" }, { key: K }, { key: "alert:c" }]
  assert.deepEqual(pinDeepLinkedItem(items, K).map((i) => i.key), [K, "run:a", "decision:b", "alert:c"])
  assert.equal(pinDeepLinkedItem(items, null), items)
  assert.equal(pinDeepLinkedItem(items, "decision:zzz"), items)
})

test("deepLinkNeedsAllFilter only widens narrowed filters with a missing target", () => {
  const K = decisionInboxKey(ID)
  assert.equal(deepLinkNeedsAllFilter([{ key: "run:a" }], K, "done"), true)
  assert.equal(deepLinkNeedsAllFilter([{ key: K }], K, "done"), false)
  assert.equal(deepLinkNeedsAllFilter([], K, "all"), false)
  assert.equal(deepLinkNeedsAllFilter([], null, "done"), false)
})

test("clipTextWithLink never truncates the link and respects max", () => {
  const link = `https://x.app/work?brief=${ID}`
  const out = clipTextWithLink("y".repeat(2000), link, 900)
  assert.ok(out.length <= 900)
  assert.ok(out.endsWith(`\n${link}`))
  assert.equal(clipTextWithLink("Done.", link), `Done.\n${link}`)
  assert.equal(clipTextWithLink("Done.", null), "Done.")
})

test("run links require an exact ID and a clean HTTPS origin", () => {
  assert.equal(dockRunDeepLink("https://x.app/", ID.toUpperCase()), `https://x.app/work?run=${ID}`)
  for (const raw of ["", "bad", ID + " ", ID + "&run=" + ID]) assert.equal(dockRunDeepLink(null, raw), null)
  for (const origin of ["http://x.app", "https://user@x.app", "https://x.app/?key=X", "https://x.app/path"])
    assert.equal(dockRunDeepLink(origin, ID), null)
})
