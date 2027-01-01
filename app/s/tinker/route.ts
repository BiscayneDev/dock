import { embeddedTypography } from "@/lib/embedded-typography"
import { INLINE_PREVIEW_SANDBOX } from "@/lib/html-preview-pure"
import { readSharedTinker } from "@/lib/tinker/share"

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-DNS-Prefetch-Control": "off",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), fullscreen=(), clipboard-read=(), clipboard-write=()",
}

// srcdoc inherits the shell's CSP. Permit inline code for self-contained tools,
// but only the outer, static document may fetch. No remote frames or navigation.
const commonPolicy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob: data:; font-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'"
const headers = {
  ...privateHeaders,
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
}

export async function GET() {
  // Never embed request or artifact data in this page, including in error cases.
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>Shared preview · Tinker</title>
<style>
${await embeddedTypography()}
*{box-sizing:border-box}
body{margin:0;height:100vh;height:100dvh;display:flex;flex-direction:column;background:#faf9f6;color:#152f30;font:var(--type-body)}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px clamp(14px,2vw,28px);background:#10292d;color:#fff7e7}
strong{display:flex;align-items:center;gap:9px;font-size:16px;letter-spacing:-.035em;font-weight:590}
small{font-size:var(--type-meta);color:#d1dfda;text-align:right}
main{margin:auto;text-align:center;padding:24px}
h1{font:var(--type-section);letter-spacing:-.035em;margin:0}
p{margin:8px auto;color:#46615d;max-width:40ch}
iframe{flex:1;width:100%;min-height:0;background:white;border:none}
</style>
</head>
<body>
<header><strong><svg width="22" height="22" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M27 2 4 33q10-4 20-3zM31 11l13 22-16-3zM2 37q18-7 44 0L36 43H11z"/></svg>Tinker</strong>
<small>Shared preview · Changes aren’t saved</small></header>
<main role="status"><h1>Opening preview…</h1><p></p><noscript>Enable JavaScript to open this preview.</noscript></main>
<script>
(async () => {
  const status = document.querySelector('main')
  function unavailable() {
    status.querySelector('h1').textContent = 'This preview isn’t available'
    status.querySelector('p').textContent = 'Check that you opened the full link, or ask the sender for a new one.'
    status.hidden = false
  }
  try {
    const token = location.hash.slice(1)
    history.replaceState(null, '', '/s/tinker')
    // Opening another link in this tab can be a fragment-only navigation.
    window.addEventListener('hashchange', () => location.reload())
    if (!/^[a-f0-9]{64}$/.test(token)) return unavailable()
    const response = await fetch('/s/tinker', {
      method:'POST', credentials:'omit', mode:'same-origin', cache:'no-store', redirect:'error',
      headers:{'Content-Type':'application/json','X-Tinker':'1'}, body: JSON.stringify({token})
    })
    if (!response.ok) return unavailable()
    const {html} = await response.json()
    if (!html || typeof html !== 'string') return unavailable()
    const frame = document.createElement('iframe')
    frame.title = 'Shared Tinker project'
    frame.setAttribute('sandbox', '${INLINE_PREVIEW_SANDBOX}')
    frame.referrerPolicy = 'no-referrer'
    frame.srcdoc = ${JSON.stringify(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${commonPolicy}; connect-src 'none'">`)} + html
    status.hidden = true
    document.body.append(frame)
    window.addEventListener('pagehide', () => { frame.remove(); unavailable() }, {once:true})
  } catch { unavailable() }
})()
</script>
</body>
</html>`, { headers: {
    ...privateHeaders,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": commonPolicy + "; connect-src 'self'; frame-ancestors 'none'",
  } })
}

async function readToken(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder("utf-8", { fatal:true })
  let raw = "", length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > 128) {
      void reader.cancel().catch(() => {})
      return null
    }
    raw += decoder.decode(value, { stream:true })
  }
  return /^\s*\{\s*"token"\s*:\s*"([0-9a-f]{64})"\s*\}\s*$/.exec(raw + decoder.decode())?.[1]
}

export async function POST(request: Request) {
  const url = new URL(request.url)
  const h = request.headers
  if (url.search || h.get("origin") !== url.origin || h.get("x-tinker") !== "1" ||
      h.get("content-type")?.toLowerCase() !== "application/json" ||
      (h.has("sec-fetch-site") && h.get("sec-fetch-site") !== "same-origin")) {
    return new Response(null, { status:403, headers })
  }
  const token = await readToken(request).catch(() => null)
  const html = token && await readSharedTinker(token, url.origin).catch(() => null)
  return html ? Response.json({ html }, { headers }) : new Response(null, { status:404, headers })
}
