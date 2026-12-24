// Text only. Only the existing sandboxed preview component can render HTML.
function inline(line: string) {
  return line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part,i) =>
    i%2 === 0 ? part : part.startsWith("`") ? <code key={i}>{part.slice(1,-1)}</code> : <strong key={i}>{part.slice(2,-2)}</strong>)
}

export function Prose({text}: {text:string}) {
  return <div data-answer>{text.split(/^```[^\n]*$/gm).map((section, index) =>
    index%2 ? <pre key={index}><code>{section.trimEnd()}</code></pre> :
    section.trim().split(/\n\n+/).map((paragraph,i)=>{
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
