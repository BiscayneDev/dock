import assert from "node:assert/strict"
import { createHmac, randomBytes, randomInt } from "node:crypto"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { createClient } from "@supabase/supabase-js"

// Temporary JWTs and login exist only inside this local fixture. No environment
// supabase URL or user token is used. Each RPC is an independent HTTP transaction.
export async function startPostgrest(pg, t, prepare) {
  const password = randomBytes(32).toString("hex")
  const secret = randomBytes(32).toString("hex")
  await pg.db.query("create role rpc_login login noinherit password '" + password + "'")
  await pg.db.query(`
    create or replace function auth.uid() returns uuid language sql stable as
      $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    alter role service_role bypassrls;
    grant usage on schema public,auth to service_role,authenticated,anon;
    grant authenticated,anon,service_role to rpc_login;
  `)
  await prepare(pg.db)
  const port = randomInt(48001,61000)
  const url = "http://127.0.0.1:" + port
  const proc = spawn(process.env.POSTGREST_BIN, [], { env: {
    PGRST_DB_URI: "postgres://rpc_login:" + password + "@127.0.0.1:" + pg.port + "/postgres",
    PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: secret, PGRST_SERVER_HOST: "127.0.0.1",
    PGRST_SERVER_PORT: String(port), PGRST_LOG_LEVEL: "error",
  }, stdio: ["ignore","ignore","pipe"] })
  proc.stderr.resume()
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc,"exit")
      proc.kill()
      await exited
    }
  })
  for (let i=0;i<100;i++) {
    if (proc.exitCode !== null) throw Error("PostgREST exited")
    if (await fetch(url).then(r => r.ok).catch(() => false)) break
    await delay(80)
  }
  function session(role, sub) {
    const encode = o => Buffer.from(JSON.stringify(o)).toString("base64url")
    const data = encode({alg:"HS256",typ:"JWT"})+"."+encode({role,sub,exp:Math.floor(Date.now()/1000)+300})
    const jwt = data+"."+createHmac("sha256",secret).update(data).digest("base64url")
    return createClient(url, jwt, { auth: { persistSession:false,autoRefreshToken:false,detectSessionInUrl:false },
      global:{fetch:(input,init) => {
        const dest = new URL(input)
        assert.equal(dest.origin,url)
        dest.pathname=dest.pathname.replace(/^\/rest\/v1/,"")
        return fetch(dest,{...init,redirect:"error"})
      }} })
  }
  return { ...pg, session }
}
