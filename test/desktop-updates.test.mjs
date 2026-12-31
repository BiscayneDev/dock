import assert from "node:assert/strict"
import test from "node:test"
import {readFileSync} from "node:fs"

const read = path => readFileSync(path, "utf8")
test("signed updater uses native Sparkle controls and explicit consent, not a web bridge or check-only request", () => {
  const native = read("desktop/main.swift")
  assert.match(native, /app.addItem\(withTitle: "Check for Updates…", action: #selector\(checkForUpdates\)/)
  assert.match(native, /guard DockUpdatePolicy.canInstallUpdates, let item = updateMenuItem else \{ return \}/)
  assert.match(native, /SPUStandardUpdaterController\(startingUpdater: false,/)
  assert.match(native, /controller\.startUpdater\(\)/)
  assert.match(native, /guard updaterController.updater.canCheckForUpdates else \{ return \}/)
  assert.match(native, /guard restart\.runModal\(\) == \.alertFirstButtonReturn else \{ return \}/)
  assert.match(native, /updaterController\.checkForUpdates\(nil\)/)
  assert.match(native, /Save any unsent drafts and finish active terminal sessions/)
  assert.match(native, /This build cannot install updates/)
  assert.match(native, /This local\/test build will not download or install code/)
  assert.doesNotMatch(native.slice(native.indexOf("switch action"), native.indexOf("@objc private func showAboutDock")), /checkForUpdates|updaterController|updateMenuItem/)
  assert.doesNotMatch(native, /DockUpdateCheck\.fetch|checkForUpdatesInBackground/)
})
test("signed updater requires a Developer ID signed Dock application and the fixed signed channel", () => {
  const source = read("desktop/Updates.swift")
  assert.match(source, /https:\/\/dock-harness\.vercel\.app\/updates\/macos\/appcast\.xml/)
  assert.match(source, /certificate leaf\[field\.1\.2\.840\.113635\.100\.6\.1\.13\] exists/)
  assert.match(source, /SecStaticCodeCheckValidity/)
  assert.match(source, /decoded\.count == 32/)
  assert.match(source, /decoded\.base64EncodedString\(\) == key/)
  assert.match(source, /SUSignedFeedFailureExpirationInterval"\] as\? Int == 0/)
  assert.match(source, /guard updateCheck == \.updates else/)
  assert.match(source, /feedURLString\(for updater: SPUUpdater\) -> String\? \{ DockUpdatePolicy\.feed \}/)
  for (const key of ["SUVerifyUpdateBeforeExtraction","SURequireSignedFeed","SURequireFeedBundleIdentifier"]) {
    assert.ok(source.includes('"' + key + '": true'))
  }
  for (const key of ["SUAllowsKeyRotationBeforeExtraction","SUAllowsPackageUpdates","SUEnableAutomaticChecks","SUAutomaticallyUpdate","SUAllowsAutomaticUpdates","SUEnableSystemProfiling","SUEnableJavaScript"]) {
    assert.ok(source.includes('"' + key + '": false'))
  }
  assert.doesNotMatch(source, /URLSession|Process\(|setFeedURL/)
})
test("embedded official framework is pinned by digest, verified before extraction, and separate from local builds", () => {
  const builder = read("desktop/build.sh")
  const fetch = read("desktop/fetch-sparkle.sh")
  const digest = "5bf1bedbee125ed4de7fa2499969976ba5bd8e2a5bd0c2e3a6ad8757178ac528"
  assert.ok(fetch.includes("version=2.11.2"))
  assert.ok(fetch.includes(digest) && builder.includes(digest))
  assert.ok(fetch.indexOf("checksum mismatch") < fetch.indexOf("tar -xJf"))
  assert.ok(builder.indexOf("checksum mismatch") < builder.indexOf("tar -xJf"))
  assert.match(builder, /\[\[ -n "\$sparkle" && -n "\$updateKey" \]\]/)
  assert.match(builder, /ditto "\$pinned\/Sparkle\.framework" "\$contents\/Frameworks\/Sparkle\.framework"/)
  assert.match(builder, /@executable_path\/\.\.\/Frameworks/)
  assert.match(builder, /--scratch-path .build\/signed-updater/)
  assert.match(builder, /SUFeedURL -string 'https:\/\/dock-harness\.vercel\.app\/updates\/macos\/appcast\.xml'/)
  assert.match(builder, /SUSignedFeedFailureExpirationInterval -integer 0/)
  assert.match(builder, /codesign --force --sign - --timestamp=none "\$bundle"/)
  assert.doesNotMatch(builder, /codesign --force --deep --sign|spctl --master-disable/)
})
test("bundle records actual Git provenance and monotonic release metadata", () => {
  const builder = read("desktop/build.sh")
  assert.match(builder, /<key>CFBundleVersion<\/key><string>7<\/string>/)
  assert.match(builder, /<key>CFBundleShortVersionString<\/key><string>1\.2\.3<\/string>/)
  assert.match(builder, /revision=Unavailable\ntree=unverified/)
  assert.match(builder, /rev-parse --show-toplevel/)
  assert.match(builder, /rev-parse --verify HEAD/)
  assert.match(builder, /status --porcelain --untracked-files=normal/)
  assert.match(builder, /tree=clean; else tree=modified/)
  for (const field of ["DockSourceRevision", "DockSourceTree", "DockBuiltAt"]) assert.ok(builder.includes(field))
  assert.ok(builder.indexOf("DockSourceRevision") < builder.indexOf("codesign --force"))
})
