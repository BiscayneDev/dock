import { embeddedTypography } from "@/lib/embedded-typography"
import {actionDocument,previousWeeklyTemplates} from "@/lib/tinker/actions"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { publisherContext } from "@/lib/tinker/access"

export async function GET(request:Request) {
  if(!await publisherContext())return new Response(null,{status:404})
  if(new URL(request.url).searchParams.has("access"))return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}})
  const canvas=await readFile(path.join(process.cwd(), "app/tinker/canvas.html"), "utf8")
  const sync=await readFile(path.join(process.cwd(),"app/tinker/sync.mjs"),"utf8")
  const budget=Number(process.env.DOCK_TINKER_BUDGET_CENTS || 100)
  const queued=process.env.DOCK_TINKER_QUEUE==="1" && Number.isInteger(budget) && budget>0 && budget<=2000
  const typography = await embeddedTypography()
  return new Response(canvas.replace("<style>", () => "<style>" + typography).replace("/*PREVIOUS_WEEKLY*/[]",()=>JSON.stringify(previousWeeklyTemplates)).replace("/*WEEKLY*/null",()=>JSON.stringify(actionDocument).replaceAll("<","\\u003c")).replace("/*BOARD*/",()=>sync.replace("export function syncCanvas","function syncCanvas")).replace("const queuedBuilds=0", "const queuedBuilds="+(queued?budget:0)), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self' about:; font-src data:; img-src data: blob:; media-src blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    },
  })
}
