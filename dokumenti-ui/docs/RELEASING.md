# Releasing a Dokumenti app (Tabele, Tekst, …)

`npm run release` in an app folder runs its `scripts/build.js --release`, which uses the shared
`../dokumenti-ui/scripts/release.js` (signing, notarisation, DMG) and `../dokumenti-ui/scripts/notices.js`
(third-party notices). Publisher: OMNITASK d.o.o. Sarajevo, Apple Team ID `22FX9VSZ3M`.

## Prerequisites

- A Mac with Xcode Command Line Tools (`xcrun notarytool`, `xcrun stapler`, `codesign`, `spctl`, `hdiutil`, `lipo`).
- `npm install` done in the app folder; `../dokumenti-ui` next to it.
- The **Developer ID Application** certificate of team 22FX9VSZ3M with its private key in the login keychain
  (`security find-identity -v -p codesigning` must list exactly one `Developer ID Application: … (22FX9VSZ3M)`;
  with several, pick one with `DOKUMENTI_SIGN_IDENTITY=<sha1>`).
- Notarisation credentials (one-time setup below). Signing needs Apple's timestamp server, notarisation needs the
  notary service: both need the network.

> **Keep the Mac unlocked for the whole release run.** notarytool keeps the `dokumenti-notary` profile in a part of the
> keychain that cannot be read while the screen is locked; a locked screen makes the preflight fail with
> "No Keychain password item found for profile". Running the release under `caffeinate -d -i -u` stops the display
> sleeping (and so auto-locking) meanwhile.

## One-time setup: notarisation credentials

`release.js` uses one of two modes, chosen automatically:

1. **Keychain profile** (default, `dokumenti-notary`; another name with `DOKUMENTI_NOTARY_PROFILE`). Create it once,
   in either of two ways. `notarytool` asks for any secret itself and stores it in the login keychain; nothing goes
   into the repository or the shell history.
   - **Apple ID + app-specific password.** Make an app-specific password at account.apple.com → Sign-In and
     Security → App-Specific Passwords, then:
     ```sh
     xcrun notarytool store-credentials "dokumenti-notary" --apple-id <your Apple ID email> --team-id 22FX9VSZ3M
     ```
   - **App Store Connect API key.** In App Store Connect → Users and Access → Integrations → Team Keys, create a key
     (role Developer is enough), download the `AuthKey_<KEY ID>.p8` (only possible once) and note the key ID and the
     issuer ID, then:
     ```sh
     xcrun notarytool store-credentials "dokumenti-notary" --key <path/to/AuthKey_KEYID.p8> --key-id <key ID> --issuer <issuer ID>
     ```
     Keep the .p8 somewhere private (not in the repo); the profile holds its own copy.

   Check: `xcrun notarytool history --keychain-profile dokumenti-notary` (prints the history, or "No submission history").
2. **API key used directly** (CI, or a Mac without the profile): set all three of `DOKUMENTI_NOTARY_KEY` (path to the
   .p8), `DOKUMENTI_NOTARY_KEY_ID`, `DOKUMENTI_NOTARY_ISSUER`. The key ID and issuer are printed as `<redacted>`.

If the credentials are missing or rejected, the release stops in preflight before building anything and prints
both ways to create the profile.

## Release commands

```sh
cd ../tabele && npm run release          # dist/Tabele-<version>-arm64.dmg + dist/Tabele-<version>-arm64.zip
cd ../tekst  && npm run release          # dist/Tekst-<version>-arm64.dmg + dist/Tekst-<version>-arm64.zip
npm run release -- --universal           # dist/<App>-<version>-universal.dmg + .zip (arm64 + x86_64, about 1.8x the size)
npm run release -- --skip-notarize       # sign + DMG only, no upload (for testing the signed app)
npm run release -- --dry-run             # print every command against the bundle already in dist/
```

A full release uploads the app (zipped) and then the DMG to Apple's notary service. Tekst's full release currently
REFUSES to build (see "Licences" below).

## What each step does and verifies

1. **Preflight**: exactly one Developer ID Application identity for the team; notary credentials work
   (`notarytool history`). Nothing is built if this fails.
2. **Notices** (`scripts/notices.js` in the app): lists every package that ships (production dependency tree; Tekst:
   the esbuild metafile of the renderer bundle), with licence id and full licence text; fails on a licence outside
   the allow-list or without a licence text, naming the package. Reviewed decisions: `scripts/licence-review.json`
   (overrides for packages without a licence file; exceptions, which may block a public release).
3. **Package** with @electron/packager (no ad-hoc signature). Info.plist: `CFBundleIdentifier` = package.json
   `bundleId`, `CFBundleShortVersionString` = `version`, `CFBundleVersion` = UTC `YYYYMMDDHHmm` (strictly increasing,
   `dist/.build-number`), `NSHumanReadableCopyright` = `copyright`, `LSMinimumSystemVersion` = what Electron's own
   Info.plist declares (13.0 for Electron 45), category productivity. Copied into `Contents/Resources`: `LICENSE`,
   `THIRD-PARTY-NOTICES.txt`, `SOURCE.txt`, `LICENSE.electron.txt`, `LICENSES.chromium.html`; every package inside
   `app.asar` is checked against the notices.
4. **Sign** inside-out with the hardened runtime and a secure timestamp (`--options runtime --timestamp`, no
   `--deep`; entitlements `build/entitlements.mac.plist` on the app, helper apps and executables), then
   `codesign --verify --deep --strict`, the `runtime` flag, and `lipo -archs` of the main executable, every helper
   and Electron Framework (`arm64`, or `arm64 x86_64` for `--universal`).
5. **Notarise the app**: `ditto -c -k --keepParent` → `notarytool submit --wait` → on anything but Accepted the
   notarisation log is printed and the release stops → `stapler staple` + `stapler validate` on the app.
6. **Update ZIP** for the in-app updater: `ditto -c -k --sequesterRsrc --keepParent <App>.app
   dist/<App>-<version>-<arm64|universal>.zip`, from the same signed, notarised and stapled app. Squirrel.Mac (Electron's
   `autoUpdater` on macOS) only installs ZIP updates, unpacks them with `ditto -x -k` and checks the unpacked app against
   the installed app's designated requirement (same Developer ID team), so the archive must hold `<App>.app` itself at
   the top level with its symlinks intact. Checked by hand on 1 Dec 2026 with the notarised universal Tabele 1.0.1: the
   unpacked copy passes `codesign --verify --deep --strict` against the team requirement, `stapler validate` and
   `spctl` (`source=Notarized Developer ID`). The ZIP is not submitted to the notary itself (it carries the stapled app).
7. **DMG** built from the stapled app (so the copy users drag out opens offline), signed and verified.
8. **Notarise the DMG** → staple + validate it.
9. **Gatekeeper**: `spctl -a -t exec -vv` on the app (expect `source=Notarized Developer ID`) and
   `spctl -a -t open --context context:primary-signature -vv` on the DMG.
10. Prints the DMG's and the ZIP's path, size and sha256, and the notarisation submission IDs.

## Publishing (GitHub release, read by the update server)

dokumenti-server (`dokumenti/server/API.md`, "Update feed") offers a release to the apps' in-app updater. Its rules
decide the names:

- [ ] **Tag** `<app>-v<semver>` on `omnitaskba/dokumenti`, e.g. `tabele-v1.0.2` (lower-case app, no other tag form; not
      a draft, not a prerelease — both are ignored).
- [ ] **Upload the `.dmg` AND the `.zip`** from `dist/` with their names unchanged (`Tabele-1.0.2-universal.dmg`,
      `Tabele-1.0.2-universal.zip`; the `-universal` / `-arm64` token decides which Macs get it). Without the `.zip`
      the app only offers "Download…" (no "Install and Restart"); without the `.dmg` macOS clients are not offered
      the release at all.
- [ ] **Windows** (when available): upload `Tabele-<version>-win-x64-setup.exe` (`npm run installer:win`) and put this
      line in the release notes, exactly once for that file (what `openssl dgst -sha256 <file>` prints):

      ```
      sha256(Tabele-1.0.2-win-x64-setup.exe)= <64 lower-case hex>
      ```

      Without it the Windows app offers only "Download…" (it never runs an installer it cannot verify).
- [ ] **Release notes** are shown in the app as plain text (Markdown source, max 4000 characters); write them for
      users. Keep the `sha256(...)` line at the end.
- [ ] After publishing: the update server caches the list for up to ~15 minutes. Then, from an older signed version,
      App menu → Check for Updates… shows the new version.

## Testing the DMG on another Mac

1. Copy the DMG the way users get it (download it from where it will be published, or AirDrop / a browser), so it
   carries the quarantine attribute (`xattr -p com.apple.quarantine <dmg>` shows it).
2. Open it: no warning other than the usual "downloaded from the internet" confirmation, and the window shows the
   app and the Applications link.
3. Drag the app to Applications and start it, once with the network off (the stapled ticket must suffice).
4. `spctl -a -t exec -vv /Applications/<App>.app` → `accepted`, `source=Notarized Developer ID`;
   `xcrun stapler validate /Applications/<App>.app` → `The validate action worked!`.
5. App menu → About: version and build, copyright, licence line, the source line; Licence and Third-party notices open.
6. For a universal DMG, repeat on an Intel Mac (or check `lipo -archs` of `Contents/MacOS/<App>`).

## Pre-flight checklist (before the first public release, and every release)

- [ ] **Bundle identifier final** (`bundleId` in package.json: `app.omnitask.Tabele`, `app.omnitask.Tekst`). It must never
      change after the first public release (settings, permissions and updates are tied to it).
- [ ] **Source URL filled in**: package.json `repository.url` points to the public source of exactly this version
      (tag it). While it is empty, About and SOURCE.txt show a written offer ("available on request from OMNITASK
      d.o.o. Sarajevo"), which is a valid GPL route only if you can honour it for three years.
- [ ] **Version bumped** in package.json (`CFBundleShortVersionString`); the build number increases by itself.
- [ ] **Notices regenerated**: they are generated on every build; read the warnings (assumed licences, exceptions)
      and re-review `scripts/licence-review.json` after any dependency update (keys are `name@version`).
- [ ] `npm test` passes; `npm run release -- --skip-notarize`, then smoke the signed app
      (`dist/<App>-darwin-arm64/<App>.app/Contents/MacOS/<App> --smoke-test …`).
- [ ] Licences: nothing in `scripts/licence-review.json` with `blocksPublicRelease: true` (Tekst: the proprietary
      `@superdoc/docx-engine` — needs a written agreement with SuperDoc or a different engine).
      `DOKUMENTI_ALLOW_BLOCKED_LICENCES=1` lets a notarised build through for testing only; never distribute it.
