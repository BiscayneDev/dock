import { ArrowUpRight } from "lucide-react"
import { isSourceUrl, type ResearchReceipt } from "@/lib/chief-sources"
import styles from "./SourceReceipts.module.css"

const day = (iso:string) => new Date(iso).toLocaleDateString("en-US", {
  month:"short", day:"numeric", year:"numeric", timeZone:"UTC",
})

// Only canonical conversation reads supply this metadata. Plain text from
// the answer and the quote stays inert, including Markdown and HTML.
export function SourceReceipts({receipt,answerId}:{receipt?:unknown;answerId:string}) {
  const record = receipt as ResearchReceipt | undefined
  if (!record || record.answerId !== answerId || record.version !== 1 || !Array.isArray(record.sources)) return null
  return <section data-source-receipts="" aria-label="Research sources" className={styles.sources}>
    <header><h3>Sources</h3><span>Search snippets · Claims unchecked</span></header>
    {record.unavailable && <p>Some searches returned no usable results. Coverage is incomplete.</p>}
    {record.unbound && <p>Some references lack an exact excerpt. Check the original before relying on them.</p>}
    {record.sources.map(({url,id,title,checkedAt,publishedAt,excerpt}) => isSourceUrl(url) &&
      <article key={id}>
        <a rel="noopener noreferrer" target="_blank" href={url}>{title || new URL(url).hostname} <ArrowUpRight size={15} aria-hidden className="inline" /></a>
        <div>{new URL(url).hostname} · Checked {day(checkedAt)} · {publishedAt ? "Published "+day(publishedAt) : "Publication date unknown"}</div>
        {excerpt ? <blockquote>{excerpt}</blockquote> : <p>Exact excerpt unavailable</p>}
      </article>)}
  </section>
}
