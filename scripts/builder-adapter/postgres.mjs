import { execFileSync } from "node:child_process"
import { randomBytes, randomInt } from "node:crypto"
import { writeFileSync, readFileSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import pg from "pg"

// Loopback only, with a random per-run SCRAM password. Never read a project database URL.
export async function cluster(root, t, initialize) {
  const bin = fileURLToPath(new URL("./node_modules/@embedded-postgres/linux-x64/native/bin/", import.meta.url))
  const data = join(root, "cluster")
  const run = (file, args) => execFileSync(join(bin, file), ["-D", data, ...args], {
    env: { PATH: "/usr/bin:/bin", LANG: "C" }, stdio: ["ignore", "pipe", "pipe"],
  })
  const port = randomInt(20000, 48000)
  const password = randomBytes(24).toString("hex")
  const pw = join(root, "init")
  writeFileSync(pw, password, { mode: 0o600 })
  run("initdb", ["-U", "dock_fixture", "-A", "scram-sha-256", "--pwfile=" + pw, "--no-locale", "-E", "UTF8"])
  unlinkSync(pw)
  run("pg_ctl", ["-l", join(root, "server.log"), "-o", "-h 127.0.0.1 -k '' -p " + port, "-w", "start"])
  const clients = []
  t.after(async () => {
    try { await Promise.all(clients.map(c => c.end())) }
    finally { run("pg_ctl", ["-m", "fast", "-w", "stop"]) }
  })
  async function connect() {
    const c = new pg.Client({ host: "127.0.0.1", password, database: "postgres", user: "dock_fixture", port, ssl: false })
    await c.connect()
    clients.push(c)
    return c
  }
  const db = await connect()
  await db.query(`
    create role authenticated;
    create role anon;
    create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$select current_setting('fixture.uid',true)::uuid$$;
  `)
  if (initialize) await initialize(db)
  else {
    await db.query(`
      create table users(id uuid primary key);
      create table workspaces(id uuid primary key, owner_id uuid references users);
      create table projects(id uuid primary key, workspace_id uuid references workspaces);
      create table agents(id uuid primary key);
    `)
    for (const file of ["0005_task_queue.sql", "0012_decisions.sql"])
      await db.query(readFileSync(new URL("../../db/migrations/" + file, import.meta.url), "utf8"))
    await db.query(`
      alter table task_runs add acting_as uuid, add actor_kind text, add actor_ref text;
      grant usage on schema public,auth to authenticated;
      grant select on all tables in schema public to authenticated;
      grant insert on task_run_events to authenticated;
    `)
  }
  return { db, connect, port, restart() { run("pg_ctl", ["-l", join(root, "server.log"), "-m", "fast", "-w", "restart"]) } }
}

function column(key) {
  if (!/^[a-z_]+$/.test(key)) throw Error("Unexpected column")
  return '"' + key + '"'
}

// Minimal PostgREST query shape for the real queue and Inbox functions. Every write
// hits the disposable server. Expose neither raw SQL nor remote configuration to the tool host.
export function client(db) {
  return { from(table) {
    if (!["task_runs", "task_run_events", "decisions", "decision_verdicts"].includes(table)) throw Error("Table refused")
    const values = [], conditions = []
    let single = false, limit = "", order = "", op = "select * from " + table
    function bind(value) { values.push(Array.isArray(value) ? JSON.stringify(value) : value); return "$" + values.length }
    return {
      select() { return this },
      insert(data) {
        op = "insert into " + table + "(" + Object.keys(data).map(column) + ") values (" + Object.values(data).map(bind) + ")"
        return this
      },
      update(data) {
        op = "update " + table + " set " + Object.entries(data).map(([key,value]) => column(key) + "=" + bind(value))
        return this
      },
      eq(k,v) { conditions.push(column(k) + "=" + bind(v)); return this },
      gt(k,v) { conditions.push(column(k) + ">" + bind(v)); return this },
      in(k,v) { conditions.push(column(k) + " in (" + v.map(bind) + ")"); return this },
      single() { single = true; return this },
      maybeSingle() { single = true; return this },
      limit(n) { limit = " limit " + bind(n); return this },
      order(k,opts) { order = " order by " + column(k) + (opts.ascending ? " asc" : " desc"); return this },
      then(resolve, reject) {
        const query = op + (conditions.length ? " where " + conditions.join(" and ") : "") + order + limit +
          (op.startsWith("select") ? "" : " returning *")
        return db.query(query, values).then(({ rows }) => resolve({
          data: single ? rows[0] ?? null : rows, error: single && rows.length > 1 ? Error("Multiple rows") : null,
        }), reject)
      },
    }
  } }
}

export async function transaction(db, work) {
  await db.query("begin")
  try {
    const value = await work()
    await db.query("commit")
    return value
  } catch (error) {
    await db.query("rollback")
    throw error
  }
}
