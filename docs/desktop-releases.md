# Desktop releases and automatic updates

## Published 0.3.0 (2026-12-03)

[v0.3.0](https://github.com/cbassuarez/dmosh/releases/tag/v0.3.0) was published
as the stable latest release by
[run 47216487474](https://github.com/cbassuarez/dmosh/actions/runs/47216487474).
The annotated tag and every platform's release metadata resolve to
`57ff70d2a8dab15e17a5e54647c9e3afabb1a0d8`.

- Preflight, Mac/Windows/Linux builds, native licensed tests, package staging,
  uploaded checksums and final updater-signature verification passed. Unlocked
  source checks passed on Mac and Linux.
- All 20 public assets were uploaded. The 16 platform artifact sizes and SHA-256
  digests matched their staged metadata; the seven updater target/alias entries
  reference uploaded 0.3.0 packages with signatures.
- [Pages run 47216481896](https://github.com/cbassuarez/dmosh/actions/runs/47216481896)
  deployed that source. The live editor rendered the flower example, exposed the
  comparison slider and default-off frame restriction, and produced no page
  errors or video-upload requests in the isolated browser check.
- Local validation passed 222 JavaScript tests, 26 native core tests, the
  production build and default/licensed Tauri compile checks. Detailed mask,
  color, timing and tracking evidence is in
  [selection verification](selection-verification.md).

Installed cross-platform upgrades and subject tracking inside every desktop
webview were not exercised for this release. This publication did not change
the updater trust key, application identity or license state. Subsequent web
copy changes can advance `main` without changing these immutable installers.

Official desktop builds use Tauri's signed updater and a public GitHub Releases
feed. This adds no account or license-server requirement. Activation and trial
use remain in the existing app-data `license.json`, outside the app bundle.
Keep the identifier `art.dmosh.desktop` and the existing license public key.

The first published updater-enabled release is **0.2.3**. Users on 0.2.1 or earlier must
install it manually once. Future versions can then be downloaded in the app.
Self-built unlocked copies do not join the official trial/license update channel.

## Signing setup

The committed public key in `src-tauri/tauri.conf.json` verifies updates. The
matching private key belongs in GitHub repository secret
`TAURI_SIGNING_PRIVATE_KEY`; its password belongs in
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Never commit the private key or password,
and keep an independent secure backup. A private key cannot be recovered from
the public key or from GitHub after upload. Losing it would strand existing
clients until they manually install a new trust key.

The local setup/recovery command is:

```sh
npm run setup:updater-signing
```

It keeps the encrypted key backup under the gitignored
`.release-secrets/updater/` directory with owner-only access (directory mode
`0700`, files `0600`), validates a real signed probe before provisioning the
repository secrets, and preserves the committed trust root. Store a secure
independent copy of the protected backup and its password before relying on
GitHub alone. Recovery must use the existing matching key; the setup must not
silently replace a committed updater public key.

Updater signing is separate from the existing license-signing key and from
Apple Developer ID/Windows code signing. The existing macOS signing and
notarization configuration is retained. Without Apple signing credentials,
macOS artifacts remain ad-hoc signed and may need **Open Anyway** on first
launch; updater signatures do not remove Gatekeeper requirements.

macOS packages also contain a static `NSDockTilePlugIn` for the transparent
closed-app Dock icon. The bundle hook compiles and signs it before app signing;
release validation checks its signature, both Mac architectures, registration,
and artwork. Supplying `APPLE_CERTIFICATE` requires its password and an explicit
`APPLE_SIGNING_IDENTITY`. The hook imports it into a private temporary keychain
and removes that keychain afterward; it does not change the user's keychain
search list. See [Dock artwork and native acceptance](dock-flower.md).

Normal DIY builds leave `createUpdaterArtifacts` disabled so they do not require
our signing key. Official builds combine `tauri.conf.json` with the
`tauri.release.conf.json` overlay and `--features licensed` to generate signed
update packages. To reproduce an official build locally, provide the signing
environment variables without printing them, fetch a portable FFmpeg with
`DMOSH_RELEASE=1`, then run:

```sh
npm run tauri:checked -- build --features licensed --config src-tauri/tauri.release.conf.json -- --locked
```

## Normal release

1. Update `package.json` (and its npm lockfile),
   `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` (and its Cargo lockfile)
   to exactly the same stable version. Update release notes and complete the
   installed-build acceptance checks below.
2. Commit and push the reviewed changes, then create and push the matching
   `vMAJOR.MINOR.PATCH` tag. This triggers `.github/workflows/release.yml`.
3. The planning job checks out that tag, validates the version and public key,
   requires matching nonempty changelog notes, refuses published tags or version downgrades, confirms the signing secret
   exists, and runs lint and tests. Build jobs then check out the exact resolved
   commit. Every platform runs the locked native workspace tests with licensing
   enabled; macOS and Linux also check the unlocked source-build configuration.
   They produce macOS Apple Silicon, Windows x64, and Linux x64 bundles.
4. Each build clears its cached bundle output before packaging and rejects
   installer filenames containing another version. It stages the ordinary installers, update packages, signatures, and
   metadata with SHA-256 checksums as an isolated workflow artifact. The jobs
   cannot publish a release or change the live update feed.
5. A final job checks all three platforms, versions, source commits and
   checksums, then verifies every generated signature with standard `minisign`
   against the committed public key. It uploads into a draft release and checks
   GitHub's uploaded asset digests (or re-downloads and hashes if digest metadata
   is unavailable). Stale or unexpected assets in a draft block promotion.
   Only after every check passes does it publish the release
   and mark it latest. The existing public feed stays unchanged on failure.

Releases are serialized, and published assets are immutable to this workflow.
Rerunning a failed build can repair a draft. A published release needs a new
version; never replace an updater package at the same public URL.

For manual dispatch, supply an existing tag. `only=all` builds and publishes the
complete release. `only=macos`, `windows`, or `linux` builds only that platform
and uploads to a **draft** without updating the feed. It cannot repair a public
release; run all platforms for the next version instead. A full run is required
to publish a draft, even if partial runs have already filled it.

## Update feed and packages

The app checks:

`https://github.com/cbassuarez/dmosh/releases/latest/download/latest.json`

The manifest uses a stable SemVer, release notes, publication time, immutable
tag-specific download URLs, and the actual base64 `.sig` content. Package URLs
never point to `releases/latest/download`, so a subsequent release cannot change
the bytes behind a previously discovered update.

| Installed distribution | Update manifest key | Package |
| --- | --- | --- |
| macOS Apple Silicon `.app` / `.dmg` | `darwin-aarch64-app` | Complete `.app.tar.gz` |
| Windows x64 NSIS | `windows-x86_64-nsis` | Signed NSIS setup `.exe` |
| Windows x64 MSI | `windows-x86_64-msi` | Signed MSI, when MSI is built |
| Linux x64 AppImage | `linux-x86_64-appimage` | Signed AppImage |

Base keys `darwin-aarch64`, `windows-x86_64`, and `linux-x86_64` are included for
clients using the original Tauri target format. The Windows base key selects
NSIS. Ordinary Linux `.deb` / `.rpm` downloads remain available; use the
package manager or a manual download for those distributions. Intel macOS is
not part of the current build matrix; add and acceptance-test that architecture
before advertising it in the feed.

An update replaces the complete app, including the Rust engine, frontend and
bundled FFmpeg. Release FFmpeg acquisition fails on download or codec failure;
it never silently falls back to a developer's system FFmpeg. macOS builds also
reject FFmpeg binaries linked to non-system libraries.

## Installed-build acceptance

Source tests and signature checks do not prove an installed app can replace
itself. Before shipping the first updater release, exercise an older installed
test build against a higher version on every supported installer and OS:

- Check on launch, manual **Check for updates…**, periodic checks, offline launch,
  no-update response, release notes, download progress and retry after a lost
  connection.
- Corrupt a signed test package and verify installation is rejected. Sign with
  another key and verify rejection. Keep test feeds isolated from the public
  stable feed.
- Confirm an active render and an unsaved output prevent installation. Save the
  output, install, restart, and verify the displayed installed version changed.
- Verify the existing activation/trial count and settings survive. Process and
  save a real video after updating to exercise the bundled FFmpeg.
- Check writable installation paths and OS permission prompts. Windows exits
  during installer execution; macOS/Linux require a relaunch to run new code.
- Fail one platform job and confirm no partial release becomes public. Retry the
  draft, and verify all manifest URLs, uploaded digests and signatures before
  its promotion.

For a bad published release, publish the correction as a higher patch version.
Clients do not automatically downgrade. Rotate the updater key only through a
planned bridge release signed by the old key; changing the committed public key
alone cannot update clients that still trust the previous key.

## Local validation for 0.2.2 (2026-12-02)

- 74 JavaScript tests passed, including updater lifecycle, unsaved-output/save
  protection, release staging and signing-key probe verification. Lint,
  TypeScript/Vite build, release YAML parsing and version checks passed.
- Eight Rust workspace tests passed with official licensing enabled; the
  default unlocked desktop also passed `cargo check` with the locked graph.
- A separately identified macOS test app used an isolated localhost feed and a
  test-only key. It rejected a corrupted signed package while remaining on
  0.2.2, retried the valid package, installed and relaunched as 0.2.3, then
  reported that it was current. Its replaced app passed strict deep codesign
  verification. The test feed was stopped afterward; its HTTP configuration
  and test key are outside the repository.
- The production-config 0.2.2 macOS app, DMG and updater archive were built
  locally. Strict deep codesign and DMG checksum verification passed, and the
  updater archive verified against the committed public key. The actual Mac
  assets also passed release staging/manifest validation.

These local builds are ad-hoc signed; Apple notarization is not configured.
Windows/Linux installed-upgrade acceptance, native activation retention,
post-update native import/export, and live GitHub release promotion remain
separate checks before shipping. No tag
was pushed and no public release/feed was changed during this validation.

Other app work arrived in the shared workspace after these Mac packages were
built. All 57 updater/signing/release-focused tests and TypeScript passed again
against that combined source; its final combined native build still needs its
own acceptance. The Mac artifacts above represent the updater validation
snapshot, not the later unrelated app changes.

## Combined release validation for 0.2.2 (2026-12-03)

- The combined source passed lint, the production TypeScript/Vite build,
  181 JavaScript tests, 26 Rust workspace tests with licensing enabled, and
  the locked unlocked-source configuration check.
- A fresh combined Mac app, DMG and signed updater archive were built. Strict
  deep codesign, DMG checksums and updater signature verification passed.
  The packaged Dock plug-in passed native rendering and attach/detach checks;
  the packaged ICNS matched the expected artwork. The separate NSWorkspace
  file-icon diagnostic still shows macOS framing, as documented above.
- The release workflow now uses the supported Apple Silicon macos-15 runner.
  The release job builds every platform from the tag and verifies all packages
  before publishing. These local checks do not establish Windows/Linux
  installed upgrades, activation retention or full compositor acceptance.

## Release invocation correction (2026-12-03)

The v0.2.2 tag passed preflight and native tests but failed packaging because
an explicit npm separator in `tauriScript` duplicated the action's own separator.
No release or stable feed was published. The corrected workflow lets the pinned
Tauri action supply npm's separator. Version 0.2.3 keeps the original tag intact
and uses the same verified updater key and runtime changes as the local 0.2.2
package above. Public release downloads are verified after promotion.

The release preflight uses two JavaScript test workers, matching the validated
local command and reducing contention during lazy native-bridge imports. The
same v0.2.3 source passed the normal Pages CI; its release preflight hit the
one-second readiness assertion in two updater UI tests. The worker cap retains
all assertions and is applied by dispatching the existing tag from the current
workflow. It does not modify the tagged application or its update packages.

Linux packaging also exposed a normal AppImage working-tree symlink to the
staging helper. Current tooling skips `.AppDir` intermediates and has regression
coverage for the real `.DirIcon` layout and rejection of installer symlinks.
The workflow removes those generated intermediates before staging older tags;
a fixture using the unchanged v0.2.3 helper verified that final installer and
signature bytes remain untouched. Finished packages still receive all checksum,
source-commit, updater-signature and uploaded-byte checks.

The AppImage output directory also retains downloaded build tools whose names
end in `.AppImage`. Before staging, the Linux workflow now requires the exact
versioned dmosh AppImage and its signature to be nonempty regular files, then
removes all other generated entries from that directory. The staging and
cryptographic checks continue on the unchanged finished pair.

Release creation now verifies the existing remote tag (including annotated-tag
resolution) against the validated build commit, and omits `target_commitish`.
GitHub ignores that creation parameter for existing tags but evaluates it for
workflow-write authorization; an older workflow revision can otherwise cause
HTTP 403 with the Actions token. The tag check preserves the source pin without
requesting broader permissions. API failures now include GitHub's error message.

If only publication fails, retry it without rebuilding valid installers:

```sh
gh workflow run publish-release.yml --ref main -f tag=v0.2.3 -f source_run=47065236649
```

This manual recovery requires successful Mac, Windows and Linux build jobs from
the desktop release workflow. It uses current publication tooling with the
original tag's configuration and exact source commit, downloads that run's
immutable artifacts, and repeats every integrity, signature and upload check.
It can resume an existing draft by authenticated release listing; GitHub's
by-tag endpoint only returns published releases.

## Published 0.2.3 verification (2026-12-03)

- Mac, Windows and Linux build jobs passed in source run `47065236649`.
  Publication-only recovery run `47143665944` passed all provenance, source,
  checksum, minisign, uploaded-byte and remote-tag checks and published v0.2.3.
- All 20 public asset URLs returned HTTP 200. The live manifest has the correct
  version and immutable tag URLs for Mac, NSIS, MSI and AppImage updates;
  published artifact digests match all three platform metadata records.
- The workspace Mac app downloaded and verified the real published update,
  installed and restarted from 0.2.2 to 0.2.3, then reported that it was current.
  Its existing license-state file remained byte-identical and the replaced app
  passed strict deep codesign verification.
- Windows/Linux installed-upgrade acceptance and native import/export after this
  update remain unverified. The local trial was already expired, so this check
  establishes state retention without claiming a paid activation or render test.
