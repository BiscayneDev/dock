import assert from "node:assert/strict"
import test from "node:test"
import {readFileSync} from "node:fs"

const read = path => readFileSync(path, "utf8")
test("update checking is explicit native UI, not an automatic or web bridge action", () => {
  const native = read("desktop/main.swift")
  assert.match(native, /app.addItem\(withTitle: "Check for Updates…", action: #selector\(checkForUpdates\)/)
  assert.match(native, /guard !checkingUpdates else \{ return \}/)
  assert.match(native, /if menuItem === updateMenuItem \{ return !checkingUpdates \}/)
  assert.equal(native.match(/DockUpdateCheck\.fetch/g)?.length, 1)
  assert.match(native, /In-app installation is not yet available/)
  assert.match(native, /if result == \.alertSecondButtonReturn, let notes = notice\.notes/)
  assert.doesNotMatch(native.slice(native.indexOf("switch action"), native.indexOf("@objc private func showAboutDock")), /checkForUpdates|DockUpdateCheck|updateMenuItem/)
})
test("release checker uses one bounded anonymous repository-specific request", () => {
  const source = read("desktop/Updates.swift")
  assert.match(source, /https:\/\/api\.github\.com\/repos\/BiscayneDev\/dock\/releases\/latest/)
  assert.match(source, /URLSessionConfiguration\.ephemeral/)
  for (const field of ["httpCookieStorage", "urlCredentialStorage", "urlCache"]) {
    assert.ok(source.includes("configuration." + field + " = nil"))
  }
  assert.match(source, /completionHandler\(nil\)/)
  assert.match(source, /http\.url == releaseAPI/)
  assert.match(source, /guard data\.count < maxResponseBytes/)
  assert.match(source, /release\.html_url == notes\.absoluteString/)
  assert.doesNotMatch(source, /downloadTask|URLSessionDownload|Process\(|FileManager|browser_download_url|Authorization/)
})
test("bundle records actual Git provenance and never uses unverified source as clean", () => {
  const builder = read("desktop/build.sh")
  assert.match(builder, /<key>CFBundleVersion<\/key><string>6<\/string>/)
  assert.match(builder, /<key>CFBundleShortVersionString<\/key><string>1\.2\.2<\/string>/)
  assert.match(builder, /revision=Unavailable\ntree=unverified/)
  assert.match(builder, /rev-parse --show-toplevel/)
  assert.match(builder, /rev-parse --verify HEAD/)
  assert.match(builder, /status --porcelain --untracked-files=normal/)
  assert.match(builder, /tree=clean; else tree=modified/)
  for (const field of ["DockSourceRevision", "DockSourceTree", "DockBuiltAt"]) assert.ok(builder.includes(field))
  assert.ok(builder.indexOf("DockSourceRevision") < builder.indexOf("codesign --force"))
  assert.match(builder, /codesign --force --sign - --timestamp=none/)
})
