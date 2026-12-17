// Offline proof: a fixed operation on a parent-provided JSON snapshot. A thread
// is not a security sandbox. Paths are labels; never open files or run job code.
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads'

function search({ query, files }) {
  const hits = []
  for (const { path, text } of files) {
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const match = line.indexOf(query)
      if (match < 0) continue
      const start = Math.max(0, match - 64)
      hits.push({ path, line: index + 1, text: line.slice(start, start + 240) })
      if (hits.length === 8) return { hits }
    }
  }
  return { hits }
}

if (!isMainThread) parentPort.postMessage(search(workerData))

function valid(job) {
  if (typeof job?.query !== 'string' || !job.query.trim() || job.query.length > 128 ||
      !Array.isArray(job.files) || !job.files.length || job.files.length > 32 || Object.keys(job).length !== 2) return false
  const names = new Set()
  let bytes = 0
  for (const file of job.files) {
    if (typeof file?.path !== 'string' || typeof file.text !== 'string' || Object.keys(file).length !== 2 ||
        !/^[a-zA-Z0-9_./-]{1,128}$/.test(file.path) || names.has(file.path) ||
        file.path.split('/').some(part => !part || part === '.' || part === '..')) return false
    names.add(file.path)
    bytes += Buffer.byteLength(file.text)
    if (bytes > 65536) return false
  }
  return true
}

export async function inspectSnapshot(job) {
  if (!valid(job)) throw new Error('Invalid snapshot')
  const worker = new Worker(new URL(import.meta.url), { workerData: job, env: {}, execArgv: [] })
  let timer
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Helper timed out')), 5000)
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('Helper exited without evidence')))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}
