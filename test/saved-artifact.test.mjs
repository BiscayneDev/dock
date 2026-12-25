import test from "node:test"
import assert from "node:assert/strict"
import { savedArtifact } from "../lib/saved-artifact.ts"
import { MAX_HTML_PREVIEW_BYTES } from "../lib/html-preview-pure.ts"

const id = "998a8db7-e465-4e28-a4f6-335024c9ea20"
const meta = { projectId: "one", artifactTitle: "Partner  pipeline", artifactId: id, artifactVersion: 2 }
const text = '```html title="Partner pipeline"\n<main>Fir</main>\n```'
const saved = { role: "assistant", meta, text }

test("a persisted response carries a bounded handle, never the raw trace or source", () => {
  assert.deepEqual(savedArtifact(saved, "one"), { id, version: 2, title: "Partner pipeline" })
  assert.equal(savedArtifact(saved, "two"), undefined)
  assert.equal(savedArtifact({ ...saved, role: "user" }, "one"), undefined)
  for (const bad of [{artifactId:"preview-1"},{artifactTitle:" "},{artifactVersion:0},{artifactVersion:1.5},{artifactVersion:"2"}])
    assert.equal(savedArtifact({...saved,meta:{...meta,...bad}}, "one"), undefined)
})

test("transient, incomplete, ambiguous and clipped previews have no saved action", () => {
  assert.equal(savedArtifact({role:"assistant",text},"one"), undefined)
  for (const value of ["plain reply",text.slice(0,-3),text+"\n"+text,text.replace("Fir","x".repeat(MAX_HTML_PREVIEW_BYTES))])
    assert.equal(savedArtifact({...saved,text:value}, "one"), undefined)
})
