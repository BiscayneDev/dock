import { adminClient } from "@/lib/tenancy"
import { authenticateConnector } from "@/lib/connector"
import { stageDinghyDraft } from "@/lib/tinker/dinghy-draft"

const reply = (body: object, status: number) => Response.json(body,{
  status, headers:{"Cache-Control":"private, no-store"},
})

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const auth = await authenticateConnector(request)
    if (!auth.ok) return reply({error:"Unauthorized"},401)
    if (Number(request.headers.get("content-length")) > 16384) return reply({error:"Draft unavailable"},413)
    const raw = await request.text()
    if (Buffer.byteLength(raw) > 16384) return reply({error:"Draft unavailable"},413)
    let body: unknown
    try {body=JSON.parse(raw)} catch {return reply({error:"Draft unavailable"},400)}
    const result = await stageDinghyDraft(adminClient(),auth,body,{
      DOCK_TINKER_QUEUE:process.env.DOCK_TINKER_QUEUE,
      DOCK_TINKER_WORKSPACE:process.env.DOCK_TINKER_WORKSPACE,
    })
    return reply(result.body,result.status)
  } catch {
    return reply({error:"Draft unavailable"},503)
  }
}
