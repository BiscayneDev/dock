import assert from "node:assert/strict"
import test from "node:test"
import {spawnSync} from "node:child_process"
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {fileURLToPath} from "node:url"
import {isDockMacUpdateAsset} from "../lib/desktop-update-assets.ts"

const tool = fileURLToPath(new URL("../desktop/release-appcast.py", import.meta.url))
const shell = fileURLToPath(new URL("../desktop/release-macos.sh", import.meta.url))
const base = "https://dock-harness.vercel.app/updates/macos/"
const fakeSignature = Buffer.alloc(64, 1).toString("base64")

function run(...args) {
  return spawnSync("python3", [tool, ...args], {encoding: "utf8"})
}
function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "dock-release-test-"))
  try {
    const archive = join(dir, "Dock-1.2.3.zip")
    const feed = join(dir, "appcast.xml")
    writeFileSync(archive, "synthetic offline test archive bytes")
    const common = ["--version", "1.2.3", "--build", "7", "--archive", archive, "--signature", fakeSignature]
    const result = run("create", ...common, "--output", feed)
    assert.equal(result.status, 0, result.stderr)
    fn({dir, archive, feed, common, xml: readFileSync(feed, "utf8")})
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

test("only the exact fixed feed and canonical stable ZIP names are public", () => {
  for (const path of ["/updates/macos/appcast.xml", "/updates/macos/Dock-1.2.3.zip", "/updates/macos/Dock-9999.0.0.zip"]) {
    assert.ok(isDockMacUpdateAsset(path), path)
  }
  for (const path of [
    "/updates/macos", "/updates/macos/", "/updates/macos/key.pem", "/updates/macos/Dock-1.2.3.zip/other",
    "/updates/macos/../api/tasks", "/updates/macos/appcast.xml/","/updates/macos/appcast.xml.bak",
    "/updates/macos/Dock-01.2.3.zip", "/updates/macos/Dock-1.02.3.zip", "/updates/macos/Dock-0.2.3.zip",
    "/updates/macos/Dock-10000.2.3.zip", "/updates/macos/Dock-1.2.3-beta.zip", "/updates/macos/Dock-1.2.3.ZIP",
    "/updates/macos/Dock-1.2.3.zip\n", "/updates%2fmacos%2fappcast.xml", "/updates/macos/Dock-1.2.3.zip?x=1",
    "/api/mcp", "/home", "/api/connector/setup",
  ]) assert.equal(isDockMacUpdateAsset(path), false, path)
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8")
  assert.ok(proxy.indexOf("if (isDockMacUpdateAsset(pathname)) return response") < proxy.indexOf("supabase.auth.getUser()"))
})

test("appcast describes only the exact signed-arm64 archive and bundle identity", () => {
  fixture(({feed, common, xml}) => {
    const verified = run("verify", ...common, "--feed", feed)
    assert.equal(verified.status, 0, verified.stderr)
    assert.ok(xml.includes(base + "Dock-1.2.3.zip"))
    assert.match(xml, /<sparkle:bundleIdentifier>so.shipyard.dock.desktop<\/sparkle:bundleIdentifier>/)
    assert.match(xml, /<sparkle:hardwareRequirements>arm64<\/sparkle:hardwareRequirements>/)
    assert.match(xml, /<sparkle:minimumSystemVersion>14.0<\/sparkle:minimumSystemVersion>/)
    assert.match(xml, /<sparkle:version>7<\/sparkle:version>/)
    assert.match(xml, /<sparkle:shortVersionString>1.2.3<\/sparkle:shortVersionString>/)
  })
})

test("previous-feed checks reject rollback and ambiguous/malformed update metadata", () => {
  fixture(({feed, xml, common, archive}) => {
    const previous = (...flags) => run("check-previous", "--previous", feed, ...flags)
    assert.equal(previous("--version", "1.2.4", "--build", "8").status, 0)
    assert.equal(run("check-bootstrap", "--version", "1.2.3", "--build", "7").status, 0)
    assert.equal(run("check-bootstrap", "--version", "1.2.2", "--build", "7").status, 1)
    assert.equal(run("check-bootstrap", "--version", "1.2.3", "--build", "6").status, 1)
    for (const [version, build] of [["1.2.2", "8"], ["1.2.3", "8"], ["1.2.4", "7"], ["1.2.4", "6"], ["1.02.4", "8"], ["1.2.4", "08"]]) {
      assert.equal(previous("--version", version, "--build", build).status, 1, version + " " + build)
    }
    for (const altered of [
      xml.replace("so.shipyard.dock.desktop", "so.shipyard.other"),
      xml.replace(base + "Dock-1.2.3.zip", "https://untrusted.example/Dock-1.2.3.zip"),
      xml.replace("arm64", "x86_64"),
      xml.replace("</channel>", "<item></item></channel>"),
      xml.replace("14.0", "13.0"),
      xml.replace(fakeSignature, "not-a-signature"),
      xml.replace("<rss", '<!DOCTYPE rss [<!ENTITY x "test">]><rss'),
      xml + " ".repeat(256 * 1024),
    ]) {
      writeFileSync(feed, altered)
      assert.equal(run("verify", ...common, "--feed", feed).status, 1)
      assert.equal(previous("--version", "1.2.4", "--build", "8").status, 1)
    }
    writeFileSync(feed, xml)
    writeFileSync(archive, "changed archive size")
    assert.equal(run("verify", ...common, "--feed", feed).status, 1)
  })
})

test("release lane requires Developer ID, actual notarization and final signature verification", () => {
  const syntax = spawnSync("bash", ["-n", shell], {encoding: "utf8"})
  assert.equal(syntax.status, 0, syntax.stderr)
  const source = readFileSync(shell, "utf8")
  assert.match(source, /Developer ID Application/)
  assert.match(source, /DOCK_RELEASE_TEAM_ID/)
  assert.match(source, /TeamIdentifier=/)
  assert.match(source, /verify_team "\$verified"/)
  assert.match(source, /archive_status.*curl -q --head/)
  assert.match(source, /"\$archive_status" == 404/)
  assert.match(source, /Apple Team ID:.*Sparkle public key:/)
  assert.match(source, /notarytool submit/)
  assert.match(source, /stapler staple/)
  assert.match(source, /spctl --assess --type execute/)
  assert.match(source, /sign_update" --account "\$account" --verify "\$archive" "\$signature"/)
  assert.match(source, /sign_update" --account "\$account" --verify "\$stage\/appcast.xml"/)
  assert.doesNotMatch(source, /gh release (create|upload)|vercel deploy|security find-generic-password|--sign -/)
  if (process.platform !== "darwin") {
    const result = spawnSync("bash", [shell,"--prepare", "/tmp/nonrelease"], {encoding:"utf8"})
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Use an Apple silicon Mac/)
  }
})
