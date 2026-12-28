import type { ReactNode } from "react"
import { citationUrls } from "@/lib/beacon-quality"
import { isSourceUrl, type ResearchReceipt } from "@/lib/chief-sources"

// A model-supplied Markdown destination only becomes clickable when the
// canonical receipt for this answer contains exactly that public URL.
function references(text:string,receipt?:ResearchReceipt) {
  if(!receipt || !text.includes("]("))return text
  const parts:ReactNode[]=[]
  let offset=0
  for (const match of text.matchAll(/\[([^\]\n]{1,520})\]\((https?:\/\/[^\s]+?)(?=\[|\s|$)/gi)) {
    const url=citationUrls(match[2])[0]
    if (!url || !match[2].startsWith(url+")")) continue
    const hit=receipt.sources.find(item=>item.url===url)
    parts.push(text.slice(offset,match.index))
    const label=match[1]
    const quote=label.match(/^["“](.*)["”]$/)?.[1]
    const supported=hit && (!/^src\d+$/i.test(label) || label===hit.id) &&
      (quote===undefined || quote===hit.excerpt)
    parts.push(supported && isSourceUrl(hit.url)
      ? <a key={match.index} href={hit.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{match[1]}</a>
      : match[1]+" (source unavailable)")
    offset=match.index+match[1].length+url.length+4
  }
  return [...parts,text.slice(offset)]
}

// Text only. Only the existing sandboxed preview component can render HTML.
function formatInline(line: string, research?:ResearchReceipt) {
  return line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part,i) =>
    i%2 === 0 ? references(part,research) : part.startsWith("`") ? <code key={i}>{part.slice(1,-1)}</code> : <strong key={i}>{part.slice(2,-2)}</strong>)
}

export function Prose({text,research}: {text:string;research?:ResearchReceipt}) {
  const inline=(line:string)=>formatInline(line,research)
  return <div data-answer className="space-y-3 [&>ul]:list-disc [&>ul]:pl-5 [&>ul>li::marker]:text-[var(--dock-ready)] [&>p]:whitespace-pre-wrap">{text.split(/^```[^\n]*$/gm).map((section, index) =>
    index%2 ? <pre key={index}><code>{section.trimEnd()}</code></pre> :
    section.trim().split(/\n\n+|(?<=^\|[^\n]*\|)\n(?!\|)|(?<!\|)\n(?=\|[^\n]*\|$)/m).map((paragraph,i)=>{
      const lines = paragraph.split("\n")
      const key = `${index}-${i}`
      if(lines.length>1 && lines.every(l=>l.startsWith("|") && l.endsWith("|") && !l.includes("\\|"))){
        const [head,rule,...rows]=lines.map(line=>line.slice(1,-1).split("|").map(c=>c.trim()))
        if(rule.every(c=>/^:?-{3,}:?$/.test(c)) && [head,...rows].every(row=>row.length===rule.length)){
          return <div key={key} className="overflow-auto"><table>
            <thead><tr>{head.map((c,k)=><th scope="col" key={k}>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((row,r)=><tr key={r}>{row.map((c,k)=><td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
          </table></div>
        }
      }
      if (lines.every(l=>/^[-*] /.test(l))) return <ul key={key}>{lines.map((l,j)=><li key={j}>{inline(l.slice(2))}</li>)}</ul>
      if (lines.length===1 && /^#{1,4} /.test(paragraph)) return <h3 key={key}>{inline(paragraph.replace(/^#+ /,""))}</h3>
      return paragraph && <p key={key}>{inline(paragraph)}</p>
    })
  )}</div>
}
