// macOS arm64, Node 25. No application configuration or database URL.
// d=$(mktemp -d "$TMPDIR/pg.XXXXXX")
// npm install --prefix "$d" --ignore-scripts @embedded-postgres/darwin-arm64@17.12.0-beta.19 pg@8
// env -i PATH="$PATH" TMPDIR="$TMPDIR" node scripts/check-helper-reservations.mjs "$d"
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'

const [, , prefix] = process.argv
assert(process.argv.length === 3 && isAbsolute(prefix), 'expected absolute scratch npm prefix')
for (const key of Object.keys(process.env)) if (/^PG|DATABASE_URL/.test(key)) delete process.env[key]
const { Client } = createRequire(import.meta.url)(join(prefix, 'node_modules/pg'))
const bin = join(prefix, 'node_modules/@embedded-postgres/darwin-arm64/native/bin')
const dir = mkdtempSync(join(tmpdir(), 'hr-'))
const exec = (name, ...args) => execFileSync(join(bin, name), ['-D', 'data', ...args], {
  cwd: dir, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir },
})
const clients = []
async function connect(database) {
  const c = new Client({ host: join(dir, 'data'), port: 5432, user: 'postgres', database, ssl: false,
    statement_timeout: 10000, connectionTimeoutMillis: 3000 })
  await c.connect()
  clients.push(c)
  return c
}
const file = path => readFileSync(new URL('../db/' + path, import.meta.url), 'utf8')
let started = false
try {
  exec('initdb', '-U', 'postgres', '--auth-local=trust', '--auth-host=reject', '--no-sync', '-E', 'UTF8')
  exec('pg_ctl', '-w', '-l', 'log', '-o', '-F -h "" -k .', 'start')
  started = true
  const admin = await connect('postgres')
  await admin.query('create database helper_test')
  const db = await connect('helper_test')
  const queue = file('migrations/0005_task_queue.sql')
  await db.query(`create table workspaces(id uuid primary key); create table users(id uuid primary key);
    create table projects(id uuid primary key); create table agents(id uuid primary key);
    ${queue.slice(queue.indexOf('create table if not exists public.task_runs'), queue.indexOf('create index'))}`)
  await db.query(file('experimental/helper-reservations.sql'))
  await check(db, await connect('helper_test'), await connect('helper_test'))
  await db.query(file('experimental/helper-dispatch.sql'))
  const { checkDispatch } = await import('./check-helper-dispatch.mjs')
  await checkDispatch(db, await connect('helper_test'), await connect('helper_test'))
  await checkHandoff(db)
} finally {
  await Promise.allSettled(clients.map(c => c.end()))
  if (started) exec('pg_ctl', '-w', '-m', 'immediate', 'stop')
  rmSync(dir, { recursive: true, force: true })
}

// Parent, helper and resumed parent must not rely on a shared connection or JS state.
async function checkHandoff(db) {
  const { inspectSnapshot } = await import('./helper-evidence.mjs')
  const ids = Array.from({ length: 4 }, () => randomUUID())
  const [parent, workspace, project, owner] = ids
  for (const [table, id] of [['workspaces', workspace], ['projects', project], ['users', owner]]) {
    await db.query(`insert into ${table} values ($1)`, [id])
  }
  await db.query(`insert into task_runs(id,workspace_id,project_id,owner_id,status,attempts,
    lease_owner,lease_until,budget_cents,spent_cents) values ($1,$2,$3,$4,'running',1,'builder',now()+'1 hour',5,1)`, ids)
  await db.query(`insert into helper.allocations(parent_id,workspace_id,project_id,owner_id,parent_attempt,
    worker,approved,helpers_allowed,mode,depth,deadline,tools,cap_cents,parent_spent,parent_held,max_active,max_total)
    values ($1,$2,$3,$4,1,'builder',true,true,'build',0,now()+'5 minutes','{grep}',5,1,2,1,2)`, ids)
  const session = async (sql, params) => {
    const client = await connect('helper_test')
    try { return (await client.query(sql, params)).rows[0] }
    finally {
      clients.splice(clients.indexOf(client), 1)
      await client.end()
    }
  }
  const snapshot = { query: 'tempo', files: [{ path: 'src/toy.ts', text: 'start()\nconst tempo = 90' }] }
  const { id } = await session(`select helper.dispatch($1,$2,$3,1,'tempo',1,$4) as id`, [parent, workspace, project, snapshot])
  assert.ok(id)
  const { token, job } = await session('select * from helper.claim_job($1)', [id])
  const evidence = await inspectSnapshot(job)
  const { done } = await session('select helper.complete_job($1,$2,$3,0) as done', [id, token, evidence])
  assert.equal(done, true)
  const resume = () => session('select helper.resume_job($1) as result', [id])
  assert.deepEqual((await resume()).result, { hits: [{ path: 'src/toy.ts', line: 2, text: 'const tempo = 90' }] })
  assert.equal((await resume()).result, null)
  console.log('PASS disconnected parent → read-only worker thread → fresh session resumes once with exact citation')
}

async function check(db, a, b) {
  const [parent, workspace, project, owner] = Array.from({ length: 4 }, () => randomUUID())
  for (const [table, id] of [['workspaces', workspace], ['projects', project], ['users', owner]]) {
    await db.query(`insert into ${table} values ($1)`, [id])
  }
  await db.query(`insert into task_runs(id,workspace_id,project_id,owner_id,status,attempts,
    lease_owner,lease_until,budget_cents,spent_cents) values ($1,$2,$3,$4,'running',1,'worker',now()+'1 hour',10,6)`,
  [parent, workspace, project, owner])
  const reserve = async (c, key, cents = 1, tools = ['read'], scope = project, attempt = 1) =>
    (await c.query('select * from helper.reserve($1,$2,$3,$4,$5,$6,$7)',
      [parent, workspace, scope, attempt, key, cents, tools])).rows[0]
  assert.equal((await reserve(db, 'unapproved')).state, 'denied')
  await db.query(`insert into helper.allocations(parent_id,workspace_id,project_id,owner_id,parent_attempt,
    worker,approved,helpers_allowed,mode,depth,deadline,tools,cap_cents,parent_spent,parent_held,max_active,max_total)
    values ($1,$2,$3,$4,1,'worker',true,true,'build',0,now()+'10 minutes','{read,grep}',10,6,3,2,4)`,
  [parent, workspace, project, owner])
  assert.equal((await reserve(db, 'first', 2)).state, 'denied')
  // Hold the parent until BOTH independent backends are observed waiting.
  async function race(left, right) {
    assert.notEqual(a.processID, b.processID)
    await db.query('begin')
    await db.query('select id from task_runs where id=$1 for update', [parent])
    const results = Promise.allSettled([left(a), right(b)])
    try {
      for (let i = 0; ; i++) {
        const { rows } = await db.query(`select pid from pg_locks
          where not granted and pid in ($1,$2)`, [a.processID, b.processID])
        if (new Set(rows.map(row => row.pid)).size === 2) break
        assert(i < 200, 'both sessions must contend')
        await db.query('select pg_sleep(0.01)')
      }
    } finally {
      await db.query('rollback')
    }
    return (await results).map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
  }
  const last = await race(c => reserve(c, 'left'), c => reserve(c, 'right'))
  assert.deepEqual(last.map(x => x.state).sort(), ['denied', 'reserved'])
  const winner = last.find(x => x.state === 'reserved')
  assert.equal(winner.depth, 1)
  console.log('PASS concurrent last cent net of parent spend and holds')
  const change = async (c, r, action, charge = null) =>
    (await c.query('select * from helper.transition($1,$2,$3,$4,$5,$6)',
      [parent, r.id, r.parent_attempt, r.attempt, action, charge])).rows[0]
  assert.equal((await change(db, winner, 'cancel')).state, 'cancelled')
  assert.equal((await reserve(db, winner.request_key)).state, 'cancelled')
  assert.equal((await change(db, winner, 'settle', 1)).state, 'denied')
  await db.query('update helper.allocations set parent_held=0')
  for (const args of [[0], [-1], [1, []], [1, ['write']], [1, ['glob']], [1, [null]],
    [1, ['read'], randomUUID()], [1, ['read'], project, 2]]) {
    assert.equal((await reserve(db, 'invalid', ...args)).state, 'denied')
  }
  for (const set of ['approved=false', 'helpers_allowed=false', "mode='plan'", 'depth=1',
    'deadline=now()', 'max_active=0', 'parent_spent=10', 'cap_cents=6']) {
    await db.query('begin')
    await db.query(`update helper.allocations set ${set}`)
    assert.equal((await reserve(db, 'invalid')).state, 'denied', set)
    await db.query('rollback')
  }
  const duplicate = c => reserve(c, 'same', 3)
  const [one, two] = await race(duplicate, duplicate)
  assert.equal(one.state, 'reserved')
  assert.equal(one.id, two.id)
  assert.equal((await reserve(db, 'same', 2)).state, 'denied')
  assert.equal((await reserve(db, 'same', 3, ['grep'])).state, 'denied')
  console.log('PASS concurrent duplicate, conflict, cancellation and policy gates')
  await db.query('update helper.allocations set max_active=1')
  assert.equal((await reserve(db, 'second')).state, 'denied')
  await db.query('update helper.allocations set max_active=2')
  const retry = await change(db, one, 'retry')
  assert.equal(retry.attempt, 2)
  assert.equal((await change(db, one, 'settle', 1)).state, 'denied')
  assert.equal((await change(db, retry, 'settle', 4)).state, 'denied')
  assert.equal((await change(db, retry, 'settle', -1)).state, 'denied')
  for (const set of ['helper.allocations set approved=false', "helper.allocations set tools='{grep}'",
    'task_runs set spent_cents=9', 'helper.allocations set parent_held=3',
    'task_runs set attempts=2', "task_runs set status='cancelled'", 'task_runs set lease_until=now()']) {
    await db.query('begin')
    await db.query(`update ${set}`)
    assert.equal((await duplicate(db)).state, 'denied', set)
    assert.equal((await change(db, retry, 'settle', 1)).state, 'denied', set)
    await db.query('rollback')
  }
  const settled = await race(c => change(c, retry, 'settle', 2), c => change(c, retry, 'settle', 1))
  assert.deepEqual(settled.map(x => x.state).sort(), ['denied', 'settled'])
  const charge = settled.find(x => x.state === 'settled').charged
  assert.equal((await change(db, retry, 'settle', charge)).charged, charge)
  assert.equal((await change(db, retry, 'cancel')).state, 'denied')
  assert.equal((await reserve(db, 'over', 5 - charge)).state, 'denied')
  console.log('PASS attempt fencing, revocation, concurrent settle once')
  const expiring = await reserve(db, 'expires', 4 - charge)
  assert.equal(expiring.state, 'reserved')
  await db.query(`update helper.reservations set expires_at=now() where id=$1`, [expiring.id])
  assert.equal((await change(db, expiring, 'settle', 1)).state, 'expired')
  const final = await reserve(db, 'final', 4 - charge)
  assert.equal(final.state, 'reserved')
  const third = await change(db, await change(db, final, 'retry'), 'retry')
  assert.equal(third.attempt, 3)
  assert.equal((await change(db, third, 'retry')).state, 'denied')
  await db.query('update helper.allocations set approved=false')
  assert.equal((await change(a, third, 'settle', 0)).state, 'denied')
  assert.equal((await change(b, third, 'cancel')).state, 'cancelled')
  await db.query('update helper.allocations set approved=true')
  assert.equal((await reserve(db, 'fifth')).state, 'denied')
  assert.deepEqual((await db.query(`select count(*)::int as total, sum(charged)::int as spent,
    (select count(*)::int from task_runs) as runs from helper.reservations`)).rows,
  [{ total: 4, spent: charge, runs: 1 }])
  console.log('PASS expiry, lifetime limit and no executable child')
}
