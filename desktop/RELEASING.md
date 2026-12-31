# Release Dock for macOS

The old 1.2.2 (6) local build has no Sparkle trust root and only checks public
release metadata. It cannot safely install an update that introduces a *new*
signing identity or trust key. Customers need one initial verified download:
quit the old app normally after saving drafts, verify the official Developer ID
release, then copy the signed Dock.app into Applications. The bundle identifier
and app-support path stay unchanged. Back up local workspace data privately
before changing versions. Do not delete the old app data, reset WebKit storage,
or bypass Gatekeeper. Future builds use the same updater and signing identity.

## One-time setup (release owner only)

1. Confirm that the organization has an active Apple Developer Program team and
   permission for a **Developer ID Application** certificate (not Apple
   Development, Mac App Distribution, Developer ID Installer, or an ad-hoc key).
   Membership/certificate availability is not assumed. Create/import its signing
   identity into a trusted release Mac Keychain if the owner authorizes it.
2. Use the Apple-supported `xcrun notarytool store-credentials` interaction to
   create a dedicated **existing** notarization Keychain profile for that team.
   The operator handles authentication through Apple/Keychain, never chat,
   source control, or shell arguments containing passwords.
3. Fetch the pinned Sparkle distribution using `desktop/fetch-sparkle.sh`.
   Run its `bin/generate_keys --account dock-macos` **once** on the approved
   release Mac. Keep this dedicated private EdDSA key in Keychain with a
   secured offline recovery copy. Never paste/export the private key into this
   repo, chat, a public bundle, or ordinary CI logs. `-p` subsequently prints
   only the existing public key for embedding. Record the public trust key and
   expected Apple Team ID as nonsecret release records.
4. Ensure the fixed feed and versioned archives can be served by
   `https://dock-harness.vercel.app/updates/macos/` without account cookies or
   redirects. The exact public paths are `appcast.xml` and
   `Dock-MAJOR.MINOR.PATCH.zip`; all other paths keep normal authentication.
   Deploy the exact public asset allowlist **first**, with no feed or archive.
   An anonymous HTTPS GET to the canonical feed and HEAD to the proposed ZIP
   must return genuine 404 (not the old login redirect or a private preview
   access page). No placeholder feed or unsigned archive is published.

## Independent release preflight (required before every preparation and publish)

Maintain an owner-controlled, append-only release ledger **outside** the Vercel
deployment snapshots. Retain the exact signed appcast and ZIP bytes in trusted
release storage, independently backed up. For each newly published release,
record the highest-ever CFBundleShortVersionString and CFBundleVersion, the
canonical immutable ZIP URL and SHA256, the signed appcast SHA256, the full
reviewed source commit/tree, Apple Team ID and public EdDSA key, and the
production deployment ID/alias and publication time. Record all prior versioned
archives, not only the current one.

Before preparing a release, consult this independent ledger and fetch the
actual production alias anonymously (not a preview). Verify that the current
signed feed and referenced ZIP match the ledger's signed bytes and checksums,
and that the alias resolves to the expected deployment. The proposed version
**and** build must both exceed their highest-ever published values; check the
new immutable ZIP path is unused. A rolled-back website can return an older,
validly signed feed or a 404. Neither permits a version or build to be reused.
A 404 **after any recorded publication** is a release incident, never a new
bootstrap. Stop preparation/release and restore the exact latest signed feed
and referenced ZIPs from trusted release storage. `--bootstrap` is allowed
only after independently confirming there has never been a signed publication.

The preparation script checks the current reachable feed and proposed ZIP but
cannot establish historical high-water marks or production deployment state
by itself. Signer and publisher must record a passing independent preflight
before proceeding, repeat it immediately before publication, and refuse any
unexpected alias/feed/archive state.

Web rollbacks must not roll back the Mac update channel. Before/after a Vercel
rollback, verify the real production alias and all signed release bytes. If
the rollback would replace or omit any published asset, restore the exact
ledger-backed current appcast and immutable ZIPs with the desired web version
in one atomic deployment (no re-signing, rebuilding, or mutable version
reuse). Verify anonymous HTTPS bytes, checksums, signatures and the alias
again. Do not resume releases until the ledger and production match.

## Prepare, don't publish

Use an isolated, clean checkout of the reviewed source commit on Apple silicon
with macOS 14+, Swift 6, Node 24+, Python 3, npm dependencies and current Xcode.
Increment both CFBundleShortVersionString and CFBundleVersion for **every**
release. Run the existing native tests and the signed updater offline fixture.

```sh
npm ci
npm run desktop:test
export DOCK_RELEASE_TEAM_ID='YOURTEAMID' # actual 10-character Apple Team ID, not a secret
export DOCK_SIGNING_IDENTITY='Developer ID Application: Your Organization (YOURTEAMID)'
export DOCK_NOTARY_PROFILE='your-existing-dock-notary-profile'
bash desktop/release-macos.sh --prepare /absolute/unused/output-directory --bootstrap
```

The `--bootstrap` switch is **only** for the first official signed release
when the independent ledger confirms no prior publication and the canonical
fixed public appcast returns 404. For every later release omit it. A missing
or stale feed after publication is an incident, not evidence of a fresh channel.
The script validates the prior feed signature with the same dedicated key and
requires both versions to increase and the new versioned ZIP URL to return
404. It checks that the actual TeamIdentifier of the original and re-extracted
app and nested Sparkle code matches the expected team. The script then validates the application manifest
and source provenance, signs nested Sparkle executables and the Dock app
inside-out, notarizes through Apple's service, checks diagnostics, staples and
validates the ticket, verifies Gatekeeper, re-extracts the final ZIP and
re-verifies the actual distributed app. Finally it signs both archive and feed
using Sparkle, verifies them, and writes hashes/provenance including the nonsecret Apple Team ID
and public Sparkle key. Only the local final
publish directory survives success. It neither installs nor publishes anything.

## One-time signed bootstrap acceptance (distinct from Sparkle A→B)

Before the separate two-build signed-updater canary, test the actual one-time
migration from the existing 1.2.2 (6) local build. On an isolated clean Apple
silicon test Mac/VM, install the verified prior 1.2.2 app, create a synthetic
workspace, disposable drafts and optionally a disposable signed-in test
session. Record its bundle ID, installed path, About version/source and a
private backup/hash of the synthetic workspace. Never use a founder's live
data or app for this test.

Serve the exact prepared Developer ID signed, notarized and stapled bootstrap
ZIP at a controlled authorized HTTPS download origin, separate from publication.
Download it using a normal browser (not curl, an unquarantined local copy, or
an instrumented installer); confirm the OS's quarantine attribute is present,
verify the exact ZIP SHA256, extract with Finder, quit the old app normally,
replace it at the existing Applications path using Finder and launch the
signed app normally. Never remove quarantine, use `xattr -d`, override
Gatekeeper, use sudo, or otherwise bypass macOS security. A standard macOS
signature/notarization rejection is a failure to fix, not an instruction to
bypass it.

Confirm the new app opens without a security override, still uses the same
bundle identifier and storage location, shows the expected version/build and
source, and preserves the synthetic workspace/draft/session state to the
extent supported by the previous app. Save unsent text and finish terminal
sessions before quit; record any loss or state/authentication change rather
than claiming continuity. Verify the installed app's signature and stapled
ticket. Record the prior and final artifacts/hashes, quarantine presence,
observed Finder installation/launch and state outcome. A preflight-only
package check or ad-hoc fixture is not proof of this migration. Then conduct
the separate signed A→B installation test below.

## Two-build signed installation acceptance (isolated, not production)

Use an authorized clean Apple-silicon **test Mac or VM**, with synthetic
local data and a disposable signed-in test account if hosted continuity is
also being checked. Never run fault injection on the founder's installed app.
Use a controlled, separately authorized HTTPS fixture origin. This test is
not an environment-variable override of the production updater; its feed is
intentionally fixed in the signed production executable.

1. Make a separate temporary fixture-only source branch/worktree from the exact
   reviewed commit. Use `git grep -nE 'dock-harness.vercel.app/updates/macos|so.shipyard.dock.desktop|Dock Desktop|dock-macos'`
   to enumerate native/release occurrences. In that isolated branch, replace
   the fixed update-feed origin in the native updater, `build.sh`,
   `release-macos.sh`, and `release-appcast.py` with
   `https://<authorized-fixture-host>/updates/macos/` and its
   `appcast.xml`. Use a distinct bundle identifier
   `so.shipyard.dock.desktop.updaterfixture` consistently in manifest, code
   signature requirements, updater gate and appcast; a distinct application
   support directory `Dock Desktop Updater Fixture`; and separate named
   Sparkle Keychain account `dock-macos-fixture`. Update the fixture's tests
   for these exact expected constants. Do not loosen production signing checks.
   Use the same approved Developer ID team/real notarization, but never the
   production Sparkle private key. For hosted continuity use only a separately
   isolated fixture workspace; start local-only otherwise.
2. On the trusted signing Mac, create the dedicated **fixture** Sparkle key
   once and produce signed release A (fixture version 1.2.3, build 7) using
   the fixture branch's release script with `--bootstrap`, after verifying its
   HTTPS feed and versioned ZIP genuinely return 404. Preserve the resulting
   archive, appcast, checksums and provenance. Serve these *only* at the fixture
   origin. On the clean test Mac, verify the archive's signature and stapled
   ticket, copy A to Applications, launch normally, create synthetic local
   workspace data and a disposable draft. Choose the Mac menu Dock →
   Check for Updates…; confirm no newer version and no credential upload.
3. In the same fixture branch, increment the manifest version to 1.2.4 and
   build 8, commit that source, run the release script without `--bootstrap`,
   and verify both artifacts, Team ID, public fixture key and notarization.
   Before updating the fixture origin, preserve A's immutable ZIP. Publish B's
   ZIP and signed appcast together **only** on the fixture origin. On A, invoke
   the real menu; verify new-version UI, cancel once (still A, no restart), then
   accept download/install/relaunch. Verify About Dock displays B's version,
   exact source revision and build; verify the installed bundle's original
   path, correct team and signature; verify synthetic workspace and signed-in
   continuity if configured. Record both source commits, artifact hashes,
   versions and the measured result. This must be a real replacement, not an
   alert or simulated installer.
4. Reset the isolated test Mac/VM to A before each fault case. At the fixture
   origin, try a feed with one changed byte, an archive with one changed byte,
   an independently generated wrong-key feed, a signed wrong-bundle feed,
   an older/equal build, wrong hardware requirements, unavailable feed and an
   interrupted download. Verify A remains intact and usable, no silent
   fallback/relaunch occurs, and error/cancel states are honest. Restore the
   pristine signed feed/ZIP between runs, with controlled caching. Confirm the
   menu cannot initiate background installation and no local work is lost.
5. Delete the temporary fixture-only branch/worktree and retire the fixture
   host artifacts when evidence is retained. Never merge its alternate URL,
   identifier, storage path, or trust root into the production build. Then
   perform an exact production signed bootstrap and subsequent normal
   production upgrade canary on a clean test Mac before wider rollout.
   Fixture evidence validates the integration but does not prove the actual
   production feed, signing identity, or founder's signed-in state.

## Release gate / publish

- First, pass the quarantined browser ZIP/Finder bootstrap acceptance above
  on a synthetic prior 1.2.2 installation and retain the evidence. Confirm the
  updater does not initiate unsolicited automatic updates/background consent
  prompts; the current 1.2.2 ad-hoc copy still needs this one-time bootstrap.
- Complete the two-build signed installation acceptance above before public
  distribution. This is separate from the ordinary ad-hoc/native fixture tests;
  do not report the installer as verified until those steps actually pass.
- After owner approval, add the exact finalized archive and signed appcast to
  public/updates/macos/ as static deployment assets (or a controlled static
  host at those exact paths). Existing versioned archives must be immutable:
  never replace an already published version or delete an archive referenced by
  the current feed. Recheck that the exact versioned ZIP is still absent immediately
  before publication and that the previous feed and real production alias
  still match the independent release ledger. Do not edit signed feed bytes
  after signing. Publish both
  together in one atomic deployment; a partial publication must not expose a
  feed whose archive is absent.
- Verify anonymous HTTPS fetches return the exact signed bytes, full expected
  checksum, no redirects, no browser signup gate, and valid signature/ticket.
  Confirm the prior signed build can install/relaunch the new version on a
  clean test Mac before announcing automatic installation. Revoke/halt the
  feed rather than distribute an unsigned or mis-signed update.
- The pipeline deliberately disallows automatic background downloads and
  installs, package updates, unsigned feed fallbacks, embedded release-note
  scripting, and key rotation. Recover a lost key using the secured backup and
  verify its public identity. A replacement trust root requires a new
  manually installed, Developer ID signed and notarized app; never bypass
  signature verification to recover. Certificate renewal within the same
  Apple team must be verified against existing installations before ship.

References:
[Sparkle setup](https://sparkle-project.org/documentation/),
[manual framework signing](https://sparkle-project.org/documentation/sandboxing/),
[release publishing](https://sparkle-project.org/documentation/publishing/),
[security preferences](https://sparkle-project.org/documentation/customization/),
[Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
