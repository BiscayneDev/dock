// Run from the repository root. Keep the offline Mac PNGs byte-for-byte intact.
import sharp from "sharp"
import { mkdir } from "node:fs/promises"

await mkdir("public/paintings", { recursive: true })
for (const name of ["passage", "beacon"]) {
  const source = sharp(`public/desktop/${name}.png`)
  for (const width of [960, 1280, 1586]) {
    const quality = name === "passage" ? 94 : width === 1586 ? 89 : width === 1280 ? 90 : 92
    const copy = source.clone().resize({ width, withoutEnlargement: true })
      .toColourspace("srgb")
    // Compensate for downsampling fine rigging, while keeping smooth skies quiet.
    if (width < 1586) copy.sharpen({ sigma: 0.75, m1: 0.35, m2: width === 960 ? 1.6 : 1.2 })
    const result = await copy.webp({ quality, smartSubsample: true, effort: 5 })
      .toFile(`public/paintings/${name}-${width}.webp`)
    console.log(name, result.width, result.height, result.size)
  }
}
