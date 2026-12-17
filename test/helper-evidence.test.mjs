import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectSnapshot } from '../scripts/helper-evidence.mjs'

const file = { path: 'src/music.ts', text: 'start\r\nplay(note.*)\nplay(noteX)' }
const job = { query: 'note.*', files: [file] }

test('a child searches only the supplied snapshot and cites literal matches', async () => {
  assert.deepEqual(await inspectSnapshot(job), { hits: [{ path: file.path, line: 2, text: 'play(note.*)' }] })
  assert.deepEqual(await inspectSnapshot({ ...job, query: 'absent' }), { hits: [] })
})

test('reject invalid, ambiguous or oversized snapshots before dispatch', async () => {
  for (const bad of [null, { ...job, query: '' }, { ...job, command: 'ignored' },
    { ...job, files: [file, file] }, { ...job, files: [{ ...file, path: '../outside' }] },
    { ...job, files: [{ ...file, text: '長'.repeat(24000) }] }]) {
    await assert.rejects(inspectSnapshot(bad), /Invalid snapshot/)
  }
})

test('bound citations and keep the matching context of long lines', async () => {
  const text = ('x'.repeat(800) + 'note.*\n').repeat(16)
  const { hits } = await inspectSnapshot({ ...job, files: [{ ...file, text }] })
  assert.equal(hits.length, 8)
  assert.ok(hits.every(hit => hit.text.length <= 240 && hit.text.includes(job.query)))
})
