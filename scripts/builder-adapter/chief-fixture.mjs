import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"

export const owner = randomUUID(), peer = randomUUID(), outsider = randomUUID()
export const workspace = randomUUID(), other = randomUUID()
export const projects = [randomUUID(), randomUUID()]
const sql = file => readFileSync(new URL("../../db/migrations/" + file + ".sql", import.meta.url), "utf8")

export async function prepare(db) {
  // cluster() already installed the task queue. Apply the actual assistant tables
  // and the relevant membership policies, with minimal parent tables.
  await db.query("alter table projects add column name text")
  for (const file of ["0004_assistant_conversations", "0007_project_briefs_ledger", "0009_task_assignments"])
    await db.query(sql(file))
  const policies = sql("0022_workspace_members")
  for (const [start, end] of [
    ["create table if not exists public.workspace_members", "create or replace function public.workspace_role"],
    ["drop policy if exists conversations_all_owner", "-- task_runs"],
    ["drop policy if exists project_briefs_all_owner", "-- dock_connections"],
    ["drop policy if exists messages_all_owner", "commit;"],
  ]) {
    const a = policies.indexOf(start), b = policies.indexOf(end, a)
    assert.ok(a >= 0 && b > a)
    await db.query(policies.slice(a, b))
  }
  await db.query("grant select,insert,update,delete on messages,conversations,project_briefs,ledger_entries to authenticated")
  await db.query("insert into users values ($1),($2),($3)", [owner,peer,outsider])
  await db.query("insert into workspaces values ($1,$2),($3,$2)", [workspace,owner,other])
  await db.query("insert into workspace_members(workspace_id,user_id) values ($1,$2)", [workspace,peer])
  await db.query("insert into projects values ($1,$3,'Partnerships'),($2,$3,'Holdout')", [...projects,workspace])
}
