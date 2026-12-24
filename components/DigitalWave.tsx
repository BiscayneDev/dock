"use client"

import { useRef, useState, useSyncExternalStore } from "react"

const motionQuery = "(prefers-reduced-motion: no-preference)"
const wideQuery = "(min-width: 890px)"
const poster = "/shipyard-waves-poster.jpg"

function subscribe(callback: () => void) {
  const query = window.matchMedia(motionQuery)
  const wide = window.matchMedia(wideQuery)
  wide.addEventListener("change", callback)
  query.addEventListener("change", callback)
  return () => {
    query.removeEventListener("change", callback)
    wide.removeEventListener("change", callback)
  }
}

export function DigitalWave({ className }: { className: string }) {
  const mode = useSyncExternalStore(subscribe,
    () => window.matchMedia(wideQuery).matches ? "painting" : window.matchMedia(motionQuery).matches ? "video" : "poster",
    () => "painting")
  const allowMotion = mode === "video"
  const video = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)

  if (mode === "painting") return null
  return (
    <div className={`dock-wave-media ${className}`}>
      {allowMotion ? (
        <video ref={video} src="/shipyard-waves.mp4" poster={poster} autoPlay muted loop playsInline
          aria-hidden="true" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={poster} alt="" width={960} height={540} />
      )}
      {allowMotion && (
        <button type="button" className="dock-wave-toggle" onClick={() => {
          const element = video.current
          if (!element) return
          if (element.paused) void element.play().catch(() => {})
          else element.pause()
        }}>{playing ? "Pause wave" : "Play wave"}</button>
      )}
    </div>
  )
}
