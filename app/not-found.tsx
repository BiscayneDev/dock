import Link from "next/link"

export default function NotFound() {
  return (
    <main className="grid min-h-[60vh] place-content-center gap-3 p-8">
      <p className="dock-entry-label">404</p>
      <h1 className="dock-entry-title">Page unavailable</h1>
      <p className="dock-entry-copy">Check the link or return to Dock.</p>
      <Link href="/" className="w-fit underline underline-offset-4">Return to Dock</Link>
    </main>
  )
}
