import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// After helper-reservations.sql and helper-dispatch.sql, disposable DB only.
export async function checkDispatch(db, a, b) {
  const ids = Array.from({ length: 4 }, () => randomUUID())
  const [p, workspace, project, owner] = ids
  const scalar = async (c, sql, args = []) => (await c.query(`select (select ${sql}) as v`, args)).rows[0].v
  const runs = () => scalar(db, 'count(*)::int from task_runs')
  const before = await runs()
  for (const [table, id] of [['workspaces', workspace], ['projects', project], ['users', owner]]) {
    await db.query(`insert into ${table} values ($1)`, [id])
  }
  await db.query(`insert into task_runs(id,workspace_id,project_id,owner_id,status,attempts,
    lease_owner,lease_until,budget_cents,spent_cents) values ($1,$2,$3,$4,'running',1,'root',now()+'1 hour',10,6)`, ids)
  await db.query(`insert into helper.allocations(parent_id,workspace_id,project_id,owner_id,parent_attempt,
    worker,approved,helpers_allowed,mode,depth,deadline,tools,cap_cents,parent_spent,parent_held,max_active,max_total)
    values ($1,$2,$3,$4,1,'root',true,true,'build',0,now()+'10 minutes','{grep}',10,6,0,4,10)`, ids)

  // Don't infer contention from Promise.all: prove both sessions are blocked.
  async function race(left, right = left) {
    await db.query('begin')
    await db.query('select id from task_runs where id=$1 for update', [p])
    const pending = Promise.allSettled([left(a), right(b)])
    try {
      for (let i = 0; ; i++) {
        if (await scalar(db, 'count(distinct pid)::int from pg_locks where not granted and pid in ($1,$2)',
          [a.processID, b.processID]) === 2) break
        assert(i < 200, 'both sessions must contend')
        await db.query('select pg_sleep(0.01)')
      }
    } finally {
      await db.query('rollback')
    }
    return (await pending).map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
  }

  const lease = async () => (await db.query(`select status,attempts,lease_owner,lease_until from task_runs where id=$1`, [p])).rows[0]
  const original = await lease()
  const job = { query: 'needle', files: [{ path: 'a.txt', text: 'needle' }] }
  const evidence = { hits: [{ path: 'a.txt', line: 1, text: 'needle' }] }
  const dispatch = (c, key, data = job, amount = 1) => scalar(c,
    'helper.dispatch($1,$2,$3,1,$4,$5,$6)', [p, workspace, project, key, amount, data])
  const claim = async (c, id) => (await c.query('select * from helper.claim_job($1)', [id])).rows[0]
  const complete = (c, id, token, result = evidence, cost = 1) =>
    scalar(c, 'helper.complete_job($1,$2,$3,$4)', [id, token, result, cost])
  const resume = (c, id) => scalar(c, 'helper.resume_job($1)', [id])
  assert.equal(await claim(db, randomUUID()), undefined)
  const [id, duplicate] = await race(c => dispatch(c, 'same'))
  assert(id && id === duplicate)
  assert.equal(await dispatch(db, 'same', { ...job, query: 'other' }), null)
  assert.equal(await resume(db, id), null)
  const claims = (await race(c => claim(c, id))).filter(Boolean)
  assert.equal(claims.length, 1)
  const [{ token, job: saved }] = claims
  assert.deepEqual(saved, job)
  assert.equal(await complete(db, id, randomUUID()), false)
  assert.equal(await complete(db, id, token, evidence, 2), false)
  assert.equal(await complete(b, id, token), true)
  assert.equal(await complete(a, id, token), true)
  assert.equal(await complete(a, id, token, { hits: [] }), false)
  assert.deepEqual((await race(c => resume(c, id))).filter(Boolean), [evidence])
  assert.equal(await dispatch(db, 'same'), id)
  assert.equal(await resume(db, id), null)
  assert.equal(await runs(), before + 1)
  console.log('PASS durable dispatch, single claim, idempotent settlement and single resume')

  for (const invalid of [null, {}, { ...job, files: 'oops' }, { ...job, query: 'x'.repeat(65536) }]) {
    assert.equal(await dispatch(db, 'bad', invalid), null)
  }
  const retry = await dispatch(db, 'retry')
  const expireClaim = () => db.query('update helper.jobs set claim_until=now() where reservation_id=$1', [retry])
  const first = await claim(a, retry)
  assert.equal(await complete(b, retry, first.token, { hits: ['x'.repeat(32768)] }), false)
  await expireClaim()
  assert.equal(await complete(b, retry, first.token), false)
  const winners = (await race(c => claim(c, retry))).filter(Boolean)
  assert.equal(winners.length, 1)
  assert.notEqual(first.token, winners[0].token)
  assert.equal(await complete(b, retry, first.token), false)
  await expireClaim()
  const third = await claim(b, retry)
  await expireClaim()
  assert.equal(await claim(a, retry), undefined)
  assert.equal(await complete(b, retry, third.token), false)
  assert.equal(await scalar(db, 'attempt from helper.reservations where id=$1', [retry]), 3)
  console.log('PASS bounded leases, fenced retries and stale rejection')

  const cancel = (rid, attempt) => scalar(db, "(helper.transition($1,$2,1,$3,'cancel',null)).state", [p, rid, attempt])
  assert.equal(await cancel(retry, 3), 'cancelled')
  const waiting = await dispatch(db, 'waiting')
  const running = await dispatch(db, 'running')
  const ready = await dispatch(db, 'ready')
  const worker = await claim(a, running)
  assert(await complete(b, ready, (await claim(a, ready)).token))
  for (const change of ["task_runs set status='cancelled'", 'task_runs set attempts=2',
    'task_runs set project_id=null', 'task_runs set lease_until=now()', 'task_runs set spent_cents=9',
    'helper.allocations set approved=false', 'helper.allocations set deadline=now()',
    "helper.allocations set tools='{read}'", 'helper.reservations set expires_at=now()']) {
    await db.query('begin')
    const key = change.startsWith('task_runs') ? 'id' : 'parent_id'
    await db.query(`update ${change} where ${key}=$1`, [p])
    assert.equal(await claim(db, waiting), undefined, change)
    assert.equal(await complete(db, running, worker.token), false, change)
    assert.equal(await resume(db, ready), null, change)
    await db.query('rollback')
  }
  assert.equal(await cancel(running, 1), 'cancelled')
  assert.equal(await complete(b, running, worker.token), false)
  assert.equal(await resume(db, running), null)
  assert.deepEqual(await resume(db, ready), evidence)
  console.log('PASS cancellation, deadlines, scope, parent attempts and revocation across handoffs')

  // 6 spent + 2 settled + 1 reserved: either the parent or the child gets the last cent.
  const hold = (c, amount) => scalar(c, 'helper.commit_parent($1,1,$2)', [p, amount])
  assert.equal(await hold(db, 2), false)
  const [parentWon, child] = await race(c => hold(c, 1), c => dispatch(c, 'last'))
  assert.equal(parentWon, !child)
  assert.equal(await hold(db, 1), parentWon)
  assert.equal(await scalar(db, 'helper.remaining(a,now())::int from helper.allocations a where parent_id=$1', [p]), 0)
  assert.equal(await cancel(waiting, 1), 'cancelled')
  assert(await hold(db, 1))
  assert(await hold(db, 1))
  assert.equal(await hold(db, 0), false)
  assert.deepEqual(await lease(), original)
  assert.equal(await runs(), before + 1)
  console.log('PASS competing parent commitment and child reservation; no public child')
}
