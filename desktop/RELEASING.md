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
   At this stage the feed may return 404; no placeholder feed or unsigned
   downloadable archive is published.

## Prepare, don't publish

Use an isolated, clean checkout of the reviewed source commit on Apple silicon
with macOS 14+, Swift 6, Node 24+, Python 3, npm dependencies and current Xcode.
Increment both CFBundleShortVersionString and CFBundleVersion for **every**
release. Run the existing native tests and the signed updater offline fixture.

```sh
npm ci
npm run desktop:test
export DOCK_SIGNING_IDENTITY='Developer ID Application: Your Organization (TEAMID)'
export DOCK_NOTARY_PROFILE='your-existing-dock-notary-profile'
bash desktop/release-macos.sh --prepare /absolute/unused/output-directory --bootstrap
```

The `--bootstrap` switch is **only** for the first official signed release
when the fixed public appcast returns 404. For every later release omit it.
The script validates the prior feed signature with the same dedicated key and
requires both versions to increase, then validates the application manifest
and source provenance, signs nested Sparkle executables and the Dock app
inside-out, notarizes through Apple's service, checks diagnostics, staples and
validates the ticket, verifies Gatekeeper, re-extracts the final ZIP and
re-verifies the actual distributed app. Finally it signs both archive and feed
using Sparkle, verifies them, and writes hashes/provenance. Only the local final
publish directory survives success. It neither installs nor publishes anything.

## Release gate / publish

- First, use the prepared bootstrap archive on a clean Mac with a synthetic
  workspace and signed-in fixture, preserving original workspace/draft data.
  Validate launch via standard macOS security, the Check for Updates… menu,
  no auto-update or extra consent prompts, installed app replacement and
  relaunch. Save and close run/terminal/unsent drafts before an approved restart.
  The current 1.2.2 ad-hoc copy still needs this one-time bootstrap.
- Test a second **higher** signed build against a separately isolated,
  controlled HTTPS feed and corresponding fixture builds; exercise old to new,
  no update, wrong version/key/bundle/architecture, modified feed and archive,
  unavailable server, interruption, user cancellation, and resumed app/user
  state. An unauthenticated download should send no Dock credentials or customer
  data. Never use a live user's unsent work for fault injection.
- After owner approval, add the exact finalized archive and signed appcast to
  public/updates/macos/ as static deployment assets (or a controlled static
  host at those exact paths). Existing versioned archives must be immutable:
  never replace an already published version or delete an archive referenced by
  the current feed. Do not edit signed feed bytes after signing. Publish both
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
