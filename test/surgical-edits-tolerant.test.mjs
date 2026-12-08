// Run: node --test test/surgical-edits-tolerant.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { applySurgicalEdits, stripLineNumberPrefixes } from "../lib/github-repo-tools-pure.ts"

const FILE = ['export function A() {', '  return (', '    <div className="mt-5 flex flex-wrap px-4">', '      hi', '    </div>', '  )', '}', ''].join("\n")

test("line-number prefixes copied from github_read_file are stripped", () => {
  assert.equal(stripLineNumberPrefixes("3|    <div>\n4|      hi"), "    <div>\n      hi")
  assert.equal(stripLineNumberPrefixes("a | b"), "a | b")
  const r = applySurgicalEdits(FILE, [{ oldString: '3|    <div className="mt-5 flex flex-wrap px-4">', newString: '3|    <div className="mt-5 flex flex-col px-4">' }], "A.tsx")
  assert.equal(r.ok, true)
  assert.match(r.content, /flex flex-col px-4/)
})

test("indentation drift still matches one location and keeps file indentation", () => {
  const r = applySurgicalEdits(FILE, [{ oldString: '<div className="mt-5 flex flex-wrap px-4">\n  hi', newString: '<div className="mt-5 flex flex-col px-4">\n  hello' }], "A.tsx")
  assert.equal(r.ok, true)
  assert.match(r.content, /\n    <div className="mt-5 flex flex-col px-4">\n      hello\n/)
})

test("genuinely missing text still fails with guidance", () => {
  const r = applySurgicalEdits(FILE, [{ oldString: "nope()", newString: "yes()" }], "A.tsx")
  assert.equal(r.ok, false)
  assert.match(r.error, /not found/)
})
