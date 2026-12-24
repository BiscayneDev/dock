import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import sharp from "sharp"
import { createHash } from "node:crypto"

const read = path => readFileSync(path, "utf8")
const scene = read("desktop/scenery.css")
test("Both bundles use the reviewed local paintings and the same crop definitions", () => {
  const web = read("app/globals.css")
  const local = read("desktop/style.css")
  assert.match(web, /@import "..\/desktop\/scenery.css"/)
  assert.match(read("desktop/index.html"), /href="scenery.css"/)
  assert.ok(read("desktop/build.sh").includes("*.css ../public/desktop/*.png"))
  for (const [name, digest] of Object.entries({
    passage: "1b2e1e8683a3f4c01f4d9a3c189d44cf428bedafbb65b671cdaecf26311dcd55",
    beacon: "a18e86b4a46259ce8a9d169dfb79fd818267bd249bea3f05d0a462c7b97178c5",
  })) {
    assert.equal(createHash("sha256").update(readFileSync(`public/desktop/${name}.png`)).digest("hex"), digest)
    assert.ok(web.includes(`url("/desktop/${name}.png")`))
    assert.ok(local.includes(`url(${name}.png)`))
    assert.ok(scene.includes(`var(--art-${name})`))
  }
  for (const css of [web, local]) assert.ok(css.includes("var(--scene-sail)"))
})

test("Entry text remains legible even over white at the reading column edge", () => {
  const rgb = hex => hex.match(/../g).map(x => parseInt(x, 16))
  const luminance = color => color.reduce((sum, n, i) => {
    const v = n / 255
    return sum + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
  }, 0)
  const [r, g, b, a] = rgb(scene.match(/#([0-9a-f]{8}) 48%/)[1])
  const surface = luminance([r, g, b].map(value => 255 - a + value * a / 255))
  for (const token of ["paper", "gold", "steel"]) {
    const color = rgb(scene.match(new RegExp(`--scene-${token}: #([0-9a-f]{6})`))[1])
    assert.ok((luminance(color) + .05) / (surface + .05) >= 4.5, token)
  }
})

test("Weekly review has one illustration, with the tracker isolated", () => {
  assert.match(read("components/work/Studio.module.css"), /studio\[data-mode=review\] \{background:none/)
  assert.match(read("components/work/WeeklyReview.module.css"), /var\(--art-passage\)/)
  const home = read("app/home/Home.tsx")
  assert.ok(home.includes('sandbox="allow-scripts"'))
  assert.ok(home.includes("default-src 'none'"))
  assert.ok(home.includes(".home header svg"))
})

test("Desktop web copies keep the source proportions, sRGB colour and byte budget", async () => {
  for (const name of ["passage", "beacon"]) {
    for (const width of [960, 1280, 1586]) {
      const url = `/paintings/${name}-${width}.webp`
      const data = readFileSync("public" + url)
      const info = await sharp(data).metadata()
      assert.equal(info.format, "webp")
      assert.equal(info.space, "srgb")
      assert.equal(info.width, width)
      assert.equal(info.height, Math.round(width * 992 / 1586))
      assert.ok(data.length < 400000, url)
      const sheet = width === 960 && name === "passage" ? "components/work/WeeklyReview.module.css" : "app/globals.css"
      assert.ok(read(sheet).includes(url))
    }
  }
})

// Compare regions, so differences in fine brushwork don't dominate colour drift.
async function colourMap(input) {
  const pixels = await sharp(input).resize(128, 80, { fit: "fill" })
    .toColourspace("lab").raw({ depth: "float" }).toBuffer()
  return new Float32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4)
}

test("Desktop painting exports preserve the palette of the bundled originals", async () => {
  for (const name of ["passage", "beacon"]) {
    const source = await colourMap(`public/desktop/${name}.png`)
    for (const width of [960, 1280, 1586]) {
      const copy = await colourMap(`public/paintings/${name}-${width}.webp`)
      let difference = 0
      for (let i = 0; i < source.length; i += 3) {
        difference += Math.hypot(source[i] - copy[i], source[i + 1] - copy[i + 1], source[i + 2] - copy[i + 2])
      }
      const meanDeltaE76 = difference / (source.length / 3)
      assert.ok(meanDeltaE76 < 2, `${name} ${width}px mean delta E76: ${meanDeltaE76}`)
    }
  }
})

test("Golden Hour is the default from the public cover through Mac setup", () => {
  const page = read("app/page.tsx")
  for (const width of [960, 1280, 1586]) {
    assert.ok(page.includes(`/paintings/passage-${width}.webp`))
  }
  assert.doesNotMatch(page, /paintings\/beacon-/)
  assert.match(read("app/landing.module.css"), /object-position:var\(--scene-focus\)/)
  assert.match(read("app/globals.css"), /\.ob-root \.ob-desktop \{background:[^}]*var\(--scene-portrait\)/)
  const welcome = read("components/onboarding/CompanyWelcome.module.css")
  assert.match(welcome, /\.scenery \{[^}]*var\(--scene-sail\)/)
  assert.match(welcome, /data-night="true"[^}]*var\(--scene-light\)/)
  const power = read("desktop/power.css")
  assert.match(power, /#power \.picture:before\{background:var\(--scene-portrait\)/)
  assert.match(power, /\.moon #power \.picture:before\{background:var\(--scene-light\)/)
})
