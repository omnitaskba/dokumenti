# Releasing a Dokumenti app (Tabele, Slova, Skripta, XML Prikaz)

The apps are developed directly in the `omnitaskba/dokumenti` repository (`tabele/`, `tekst/`, `skripta/`,
`xmlviewer/` next to `dokumenti-ui/` and `server/`; Slova, called Tekst before 1.1.0, still lives in `tekst/`; XML
Prikaz lives in `xmlviewer/`, see "XML Prikaz" below); there is no separate
working copy to copy from. Publishing a version is: build and check it (below), commit, push, then create the GitHub
release with the files from `dist/` ("Publishing" below).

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
cd ../tekst  && npm run release          # Slova: dist/Slova-<version>-arm64.dmg + dist/Slova-<version>-arm64.zip
cd ../skripta && npm run release         # dist/Skripta-<version>-arm64.dmg + dist/Skripta-<version>-arm64.zip
cd ../xmlviewer && npm run release       # dist/XMLPrikaz-<version>-arm64.dmg + dist/XMLPrikaz-<version>-arm64.zip
npm run release -- --universal           # dist/<App>-<version>-universal.dmg + .zip (arm64 + x86_64, about 1.8x the size)
npm run release -- --skip-notarize       # sign + DMG only, no upload (for testing the signed app)
npm run release -- --dry-run             # print every command against the bundle already in dist/
```

A full release uploads the app (zipped) and then the DMG to Apple's notary service.

Windows (all three apps): `npm run installer:win` builds `dist/<App>-<version>-win-x64-setup.exe` (unsigned, per
user; electron-builder's NSIS target with the app's `scripts/installer-win.nsh`).

Microsoft Store (all three apps, on Windows): `npm run store:win` builds `dist/<App>-<version>-win-x64-store.appx`
(unsigned; Microsoft signs it). See "Microsoft Store" below.

## What each step does and verifies

1. **Preflight**: exactly one Developer ID Application identity for the team; notary credentials work
   (`notarytool history`). Nothing is built if this fails.
2. **Notices** (`scripts/notices.js` in the app): lists every package that ships (production dependency tree; Slova:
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
10. **Source maps** (Slova, Skripta, XML Prikaz): `tar -czf dist/<App>-<version>-sourcemaps.tar.gz` of
    `dist/sourcemaps/<version>/` (see "Source maps and symbolicating error reports"). Tabele has none.
11. Prints the DMG's, the ZIP's and the source maps archive's path, size and sha256, and the notarisation submission IDs.

## Publishing (GitHub release, read by the update server)

dokumenti-server (`dokumenti/server/API.md`, "Update feed") offers a release to the apps' in-app updater. Its rules
decide the names:

- [ ] **Tag** `<app>-v<semver>` on `omnitaskba/dokumenti`, e.g. `tabele-v1.0.2` (lower-case app, no other tag form; not
      a draft, not a prerelease — both are ignored). Slova: `slova-v<semver>` (see "Slova (formerly Tekst)" below).
- [ ] **Upload the `.dmg` AND the `.zip`** from `dist/` with their names unchanged (`Tabele-1.0.2-universal.dmg`,
      `Tabele-1.0.2-universal.zip`; the `-universal` / `-arm64` token decides which Macs get it). Without the `.zip`
      the app only offers "Download…" (no "Install and Restart"); without the `.dmg` macOS clients are not offered
      the release at all.
- [ ] **Source maps** (Slova, Skripta, XML Prikaz): upload `dist/<App>-<version>-sourcemaps.tar.gz` too (the
      `publish:` line names it as the third file). It is how error reports of this version get symbolicated; the
      update server ignores `.tar.gz` assets. Never upload maps as a `.zip`: the server's `classifyAsset`
      (`server/src/updates.js`) takes every non-Windows `.zip` asset for a macOS update ZIP and would offer it to
      Macs. Tabele has no maps (its renderer is not bundled).
- [ ] **Windows**: upload `Tabele-<version>-win-x64-setup.exe` (`npm run installer:win`) and put this
      line in the release notes, exactly once for that file (what `openssl dgst -sha256 <file>` prints):

      ```
      sha256(Tabele-1.0.2-win-x64-setup.exe)= <64 lower-case hex>
      ```

      Without it the Windows app offers only "Download…" (it never runs an installer it cannot verify).
- [ ] **Windows installer check passed** for the exact `setup.exe` you upload (built on the Mac): see "Windows
      installer check" below. Never publish a setup.exe that has not run on Windows.
- [ ] **Release notes**: follow "Release notes" below (a Markdown list of changes, in English and in Bosnian). Keep
      the `sha256(...)` lines at the end.
- [ ] After publishing: the update server reloads the releases list from GitHub every 10 minutes
      (`UPDATES_CACHE_SECONDS`, default 600), and its answers may be cached for another 5 minutes
      (`Cache-Control: public, max-age=300`, e.g. by Cloudflare). So within about 10 minutes, at most 15, an older
      version shows the new one under Check for Updates… (macOS app menu, Windows Help menu / Help tab).

## Source maps and symbolicating error reports

Slova, Skripta and XML Prikaz bundle their renderer with esbuild, minified (`scripts/bundle.js`), so a renderer stack
in an error report reads `at hr (src/renderer/build/app.js:7:10986)`. Tabele's renderer is not bundled: its stacks
already name the source files, and it has no maps.

- **Where the maps go.** Every `scripts/bundle.js` run (`npm run build`, `npm run release`, the Windows and Store
  builds alike) emits external maps (`sourcemap: 'external'`, `sourcesContent: false`: no `sourceMappingURL`
  comment, no copy of the source; the source is in the public repo at the tag) and moves them right away from
  `src/renderer/build/` to `<app>/dist/sourcemaps/<version>/` (`app.js.map`, Slova's `chunk-XXXX.js.map`, …).
  They are never inside the packaged app (`dist/` is excluded from packaging and from git).
- **The shipped JS is the same with or without maps** for Skripta and XML Prikaz (checked: byte-identical
  `build/*.js`). Slova's chunk file names contain an 8-character hash that esbuild computes with the map, so they differ
  between a build with and one without maps; the contents are otherwise identical, and since the names keep their
  length every line and column stays the same.
- **Released with the version**: `release.js` packs them into `dist/<App>-<version>-sourcemaps.tar.gz`; upload it
  with the release ("Publishing"). A `.tar.gz`, never a `.zip` (the update server would offer a `.zip` to Macs).

**Symbolicating a report.** Copy the stack from the error's detail page in the server admin
(`/admin/errors/<fingerprint>`, the sample's stack) into a file, then:

```sh
node dokumenti-ui/scripts/symbolicate.js slova 1.1.1 stack.txt      # app: tabele | tekst | slova | skripta | xmlviewer
pbpaste | node dokumenti-ui/scripts/symbolicate.js skripta 1.1.4 -  # or from stdin
```

It looks for the maps in `--maps <dir>`, then `<app>/dist/sourcemaps/<version>/`, then downloads
`*-sourcemaps.tar.gz` from the GitHub release `<tag>-v<version>` (`gh release download`; Slova tries `slova-v…` then
`tekst-v…`) into `$TMPDIR/dokumenti-sourcemaps/<tag>/`. Each frame it can map gets a line below it:

```
    at Ss (src/renderer/build/app.js:110:2161)
      -> src/renderer/src/app.js:331:86
    at src/renderer/build/app.js:110:2092
      -> src/renderer/src/app.js:329:15 (caretIndex)
```

Frames in bundled packages map to `node_modules/<package>/…` of the tag's `package-lock.json`. Frames it cannot map
are left as they are. For Tabele it prints the stack unchanged.

**Versions released before maps existed** (no `-sourcemaps.tar.gz` on the release): rebuild the maps from the tag. This
works because `npm ci` installs exactly the tag's `package-lock.json` (same esbuild, same dependencies), and
`prepare-maps` proves it by comparing with the released files:

```sh
REPO=$(git rev-parse --show-toplevel)  # run from the dokumenti checkout
APP=skripta TAG=skripta-v1.1.3        # tekst + slova-v… / tekst-v… for Slova, xmlviewer + xmlviewer-v… for XML Prikaz
git worktree add /tmp/maps-$TAG $TAG
cd /tmp/maps-$TAG/$APP && npm ci
node -e "require('./scripts/sync-ui').sync(); require('esbuild').build(require('./scripts/bundle').options({ sourcemap: 'external', sourcesContent: false }))"
# the released app: the DMG (or .zip) of that GitHub release; mount it / unzip it, then
npx @electron/asar extract "/Volumes/Skripta/Skripta.app/Contents/Resources/app.asar" /tmp/released-$TAG
shasum -a 256 src/renderer/build/app.js /tmp/released-$TAG/src/renderer/build/app.js   # must be equal (not for Slova, see below)
node $REPO/dokumenti-ui/scripts/symbolicate.js prepare-maps src/renderer/build /tmp/released-$TAG/src/renderer/build /tmp/maps-$TAG-out
node $REPO/dokumenti-ui/scripts/symbolicate.js $APP <version> stack.txt --maps /tmp/maps-$TAG-out
cd $REPO && git worktree remove --force /tmp/maps-$TAG
```

(`npx @electron/asar extract-file <app.asar> src/renderer/build/app.js` extracts just `app.js` into the current folder,
if only that one is needed.) `prepare-maps` pairs every released `.js` with the byte-identical rebuilt one and copies
its map under the released name; it exits 1 and names the file if any differs (then the maps would lie: do not use
them). For Slova it pairs the chunks with their 8-character hashes ignored (built without maps, the released names
differ; see above), so the `shasum` line does not hold there, only `prepare-maps`'s check does. A tag whose
`scripts/bundle.js` has no `options()` cannot be rebuilt this way.

## XML Prikaz

| | Value |
| --- | --- |
| Folder, app key, `package.json` name | `xmlviewer` |
| Product name (app bundle, DMG volume, menus) | `XML Prikaz` (`XML Prikaz.app`) |
| Bundle id | `app.omnitask.XMLPrikaz` |
| Release tag | `xmlviewer-v<semver>` (first: `xmlviewer-v1.0.0`) |
| Asset names | `XMLPrikaz-<version>-universal.dmg`, `XMLPrikaz-<version>-universal.zip` (no space: GitHub would turn it into a dot) |

- `scripts/build.js` passes `fileBase: 'XMLPrikaz'` and `tag: 'xmlviewer'` to `release.js` `run()` (the other apps use
  the defaults: the app name, and the app name lower-cased). The update server reads only assets starting with
  `XMLPrikaz-` for this app (`server/src/updates.js` `ASSET_PREFIXES`).
- **Windows: Microsoft Store only.** The GitHub releases carry the Mac files only (no setup.exe, no sha256 line for
  it). Windows copies are Store copies, whose updater is off; a setup.exe copy asking `/api/updates/xmlviewer` gets
  `update: false` (no release has an `.exe`). The landing page's Windows button for XML Prikaz goes to the Store page.
  If a setup.exe is ever published, run the installer check below first.
- Release notes: `xmlviewer/docs/RELEASE-NOTES-<version>.md`; the release body has the same form as the others, with
  the Store link instead of the Windows download.

## Windows installer check (mandatory before publishing a setup.exe)

The setup.exe is cross-built on the Mac, and nothing on the Mac runs it. Slova 1.1.0 was published without ever
running on Windows, and every run of it failed: the installer waited 30 s and quit with exit code 2. Its wait loop ran
`nsExec::Exec ${DOKUMENTI_FIND_LEGACY}` without the backticks that `!define` had removed, so nsExec started a bare
`cmd.exe` (exit 0 = "Tekst.exe is running"). Fixed in 1.1.1; `update/test.js` and `tekst/test/run.js` now require
every `nsExec::Exec` to be quoted as one parameter. So, before uploading a setup.exe, run it **silently on the Windows PC** from
the Mac with `dokumenti-ui/scripts/win-installer-check.js` (ssh, key auth; the PC needs nothing installed; name the PC
with `--host <ssh host>` or `DOKUMENTI_WIN_HOST`):

```sh
# from the repository root; <app> = tabele | tekst (Slova) | skripta | xmlviewer (XML Prikaz); S = the file you will upload
S=tekst/dist/Slova-1.1.1-win-x64-setup.exe
node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode fresh     --setup $S
node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode upgrade   --setup $S --uninstall-first --baseline-release tekst-v1.0.6
node dokumenti-ui/scripts/win-installer-check.js --app tekst --mode reinstall --setup $S --restore-release tekst-v1.0.6
# Tabele / Skripta: the same three, with --baseline-release / --restore-release <app>-v<previous version>
# XML Prikaz (no published version yet: fresh only; download names have no space):
node dokumenti-ui/scripts/win-installer-check.js --app xmlviewer --mode fresh --setup xmlviewer/dist/XMLPrikaz-1.0.0-win-x64-setup.exe
```

- **fresh**: uninstalls what is registered (app data kept), then installs; **upgrade**: from the previous *published*
  version (`--baseline-release` downloads it on the PC and checks it against its release notes' sha256 line);
  **reinstall**: the same version over itself. `--restore-release` puts the previous published version back afterwards
  (so the in-app update can still be tried at the desktop).
- Each run: refuses while the app (or Tekst.exe) is running; backs up `%APPDATA%\<settings folder>` beside it
  (`…-backup-<time>`, kept) with a sha256 of every file; runs the setup with `/S`; prints `CHECK PASS|FAIL` per item
  (exit code 0; folder and exe version; exactly one uninstall entry under the app GUID with this name and version;
  `Software\<GUID>`; ProgIDs, `OpenWithProgids`, `Applications\<App>.exe`, RegisteredApplications, Capabilities;
  Start-menu shortcut; desktop shortcut only if there was one (always after a fresh install); pre-rename folder,
  exe, shortcuts and `Applications\Tekst.exe` gone; settings byte-identical, restored from the backup if not; nothing
  left running) and ends with `… setup exit code 0, N checks passed, 0 failed`. **Publish only if all three runs end
  with exit code 0 and 0 failed.**
- Silent runs cannot see the desktop (banner text, prompts, taskbar pins, default apps, starting the app): those stay
  in the app's `docs/WINDOWS-TESTING.md` for a person at the PC.
- Files on the PC: `%USERPROFILE%\dokumenti-installer-check\` (setups, the script, the run's config).

## Slova (formerly Tekst)

Tekst was renamed **Slova** in 1.1.0. Users see only "Slova"; the machine identifiers stay `tekst`:

| | Value |
| --- | --- |
| Folder in the repository | `tekst/` (unchanged) |
| App key (update checks, feedback, diagnostics, DB rows, issue label) | `tekst` (unchanged) — the app keeps asking `/api/updates/tekst` |
| Bundle id / appId | `app.omnitask.Tekst` (unchanged: Squirrel.Mac and the Windows uninstall entry depend on it) |
| Release tag | `slova-v<semver>`, from `slova-v1.1.0` on (`release.js` prints it; older releases keep their `tekst-v…` tags) |
| Asset names | `Slova-<version>-universal.dmg`, `Slova-<version>-universal.zip`, `Slova-<version>-win-x64-setup.exe`, `Slova-<version>-win-x64.zip` |
| Issue titles, dashboard | `[Slova] …`, "Slova" |

- **The alias.** The update server treats the tag prefix `slova` as the app key `tekst` (`server/src/updates.js`
  `TAG_ALIASES`): `tekst-v…` and `slova-v…` releases form one list, newest first. A Tekst 1.0.6 copy asking
  `/api/updates/tekst?version=1.0.6&…` is offered the newest `slova-v…` release, its Squirrel feed stays
  `/api/updates/tekst/squirrel`, and the landing page's "Download Slova for Mac / for Windows" buttons switch from the
  Tekst 1.0.6 files to the Slova files by themselves. There is no `/api/updates/slova`.
- **Order: deploy the server first.** Deploy dokumenti-server with the alias **before** publishing the first
  `slova-v…` release. A server without it ignores the tag (no `<app>` key `slova`): nothing breaks, but no update is
  offered and the landing page keeps pointing at Tekst 1.0.6 until the server is deployed. Check after deploying, with
  the release still a draft: `curl 'https://dokumenti.omnitask.ba/api/updates/tekst?version=1.0.5&platform=darwin&arch=arm64'`
  still offers Tekst 1.0.6 (the alias changes nothing while there is no `slova-v…` release).
- **The sha256 line must use the new asset name**, exactly: `sha256(Slova-1.1.0-win-x64-setup.exe)= <hex>`. A line
  with the old name (`Tekst-…`) does not match the asset, and every Windows copy is then offered "Download…" only.
- **After publishing**, within about 15 minutes: `curl 'https://dokumenti.omnitask.ba/api/updates/tekst?version=1.0.6&platform=win32&arch=x64'`
  answers `"latest":"1.1.0"` with `auto.url` ending in `Slova-1.1.0-win-x64-setup.exe` and a non-null `sha256`; the
  same for `platform=darwin&arch=arm64` has `auto.feed` `…/api/updates/tekst/squirrel?version=1.0.6&arch=arm64`.
- **Release notes** of `slova-v1.1.0`: say "formerly Tekst" / "ranije Tekst" in the title line, and keep the
  `## English` / `## Bosanski` lists as usual.
- **Root `README.md`**: switch the two "Slova" download links from `tekst-v1.0.6/Tekst-1.0.6-…` to the new
  `slova-v<version>/Slova-<version>-…` files in the same commit as the version bump (the README states which lines).
- **Rollback.** If the release misbehaves, turn it into a prerelease or a draft on GitHub: the server stops offering it
  within about 15 minutes (cache 600 s plus 300 s) and offers Tekst 1.0.6 again; the landing page buttons go back to
  the Tekst files too. Copies that already updated get a fixed 1.1.1 (tagged `slova-v1.1.1`). A manual downgrade to
  the Tekst 1.0.6 DMG / setup.exe works as well (same bundle id and settings folder). Removing the alias from the
  server is never needed and would hide every `slova-v…` release.

## Release notes

The update window shows only the **list of changes**, as plain text, in the app's language. The update server makes it
from the release body (`server/src/updates.js` `releaseNotes`, `server/API.md` §4 "Release notes"); the app sends its
UI language (`lang=en|bs`) with the check. The rest of the body (system requirements, install steps, Windows warnings,
checksums) stays on the GitHub page for people who download by hand. Convention:

```markdown
**Tabele 1.0.5** for macOS 13 or later and Windows 10 or 11 (64-bit).

## English

- Faster opening of large files
- Printing works on A4 paper again

## Bosanski

- Brže otvaranje velikih datoteka
- Štampanje na A4 papiru ponovo radi

## Install

If you have an earlier version, the app offers this update by itself. Otherwise download `Tabele-1.0.5-universal.dmg` …

**Windows:** download `Tabele-1.0.5-win-x64-setup.exe` …

sha256(Tabele-1.0.5-universal.dmg)= <hex>
sha256(Tabele-1.0.5-win-x64-setup.exe)= <hex>
```

- The changes are a Markdown **list** (`- `). Only list items reach the app, one per line as `• …`; a paragraph next to
  the list does not. `**bold**`, `` `code` ``, links and other Markdown are shown as plain text (the link text only),
  so write items that read well without them.
- A heading `## English` / `## Bosanski` (any level; `Bosnian` works too) starts that language's list; it runs to the
  next heading of the same level. Bosnian apps get the Bosanski list, all others the English one. Without a Bosanski
  section, Bosnian apps get the English list; without an English heading, the list outside the language sections is
  the English one (so older bodies, a list right under the title line, still work).
- An item for **one platform** starts with a tag: `[mac]` (only Macs see it) or `[win]` (only Windows); the tag itself
  is not shown. Write a shortcut once per platform instead of "⇧⌘E (Ctrl+Shift+E on Windows)":
  `- [mac] Export as PDF… has a shortcut: ⇧⌘E` and `- [win] Export as PDF… has a shortcut: Ctrl+Shift+E`.
  An item that starts with `Windows:`, `macOS:` or `Mac:` counts as tagged too and is shown as written
  (`- Windows: the installer waits until the app has closed` reaches only Windows). Sub-items go with their item;
  untagged items reach everyone. Tag the Bosanski list the same way.
- Everything under a heading `Install`, `Download`, `Checksums`, `SHA-256` (or `Instalacija`, `Preuzimanje`) is left
  out, as are code blocks and `sha256(…)=` lines. The `sha256(<file>)=` lines are still read from the whole body for
  the Windows installer's checksum, so keep them (anywhere, e.g. at the end or under `## Checksums`).
- At most 4000 characters reach the app. Published releases are not edited for this; the rules above apply to all
  of them (their English list is shown; their `Windows:` items now reach only Windows).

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

- [ ] **Bundle identifier final** (`bundleId` in package.json: `app.omnitask.Tabele`, `app.omnitask.Tekst` (Slova keeps
      it), `app.omnitask.Skripta`, `app.omnitask.XMLPrikaz`). It must never change after the first public release
      (settings, permissions and updates are tied to it).
- [ ] **Source URL filled in**: package.json `repository.url` points to the public source of exactly this version
      (tag it). While it is empty, About and SOURCE.txt show a written offer ("available on request from OMNITASK
      d.o.o. Sarajevo"), which is a valid GPL route only if you can honour it for three years.
- [ ] **Version bumped** in package.json (`CFBundleShortVersionString`); the build number increases by itself.
- [ ] **Notices regenerated**: they are generated on every build; read the warnings (assumed licences, exceptions)
      and re-review `scripts/licence-review.json` after any dependency update (keys are `name@version`).
- [ ] `npm test` passes; `npm run release -- --skip-notarize`, then smoke the signed app
      (`dist/<App>-darwin-arm64/<App>.app/Contents/MacOS/<App> --smoke-test …`; after a `--universal` build the folder
      is `dist/<App>-darwin-universal`, which Tabele's `npm run smoke` does not look in).
- [ ] Licences: nothing in `scripts/licence-review.json` with `blocksPublicRelease: true` (currently none in any app;
      Slova pins SuperDoc to a version without the proprietary `@superdoc/docx-engine`, so it has no exceptions).
      `DOKUMENTI_ALLOW_BLOCKED_LICENCES=1` lets a notarised build through for testing only; never distribute it.
- [ ] Windows: `win-installer-check.js` fresh / upgrade / reinstall all exit code 0 and 0 failed (above).
- [ ] Windows: from the previous version installed with its setup.exe, Help → Check for Updates… → Install and Restart
      ends in the new version; `%TEMP%\dokumenti-update-*` folders older than an hour disappear about a minute after
      a later start.

## Microsoft Store

Tabele, Slova and Skripta are in the Microsoft Store, next to the direct downloads (setup.exe, zip, DMG); XML Prikaz
(key `xmlviewer`) is in the Store only on Windows. Publisher: OMNITASK d.o.o. Sarajevo (verified Partner Center developer
account). Everything below is the same for all four apps; the shared code is `dokumenti-ui/scripts/store-win.js`.

| App | Store ID | Store page | First Store version (live 2026-12-11) |
| --- | --- | --- | --- |
| Tabele | `9N4XXQHW7JCB` | https://apps.microsoft.com/detail/9N4XXQHW7JCB | 1.0.7 |
| Slova | `9MZWB85HBBD1` | https://apps.microsoft.com/detail/9MZWB85HBBD1 | 1.1.1 |
| Skripta | `9P3V3X2WBDMK` | https://apps.microsoft.com/detail/9P3V3X2WBDMK | 1.0.4 |
| XML Prikaz | `9PDWGCZ4VXXW` | https://apps.microsoft.com/detail/9PDWGCZ4VXXW | 1.0.0 (submitted 2026-12-13) |

**The Store does not pick up a GitHub release by itself.** Every new version needs its own Store submission with the
new `.appx` ("Submitting an update" below); until then Store users stay on the previous version.

Items marked *(unverified)* could not be checked when this was written. The first submissions (December 2026) went
through Partner Center in the browser; what that showed is written into "Submitting" below.

### What the Store package is

- `dist/<App>-<version>-win-x64-store.appx`: electron-builder's AppX target (the pinned electron-builder 26.18.1)
  around exactly the folder `npm run build:win` packages (`dist/<App>-win32-x64`: same exe, same `app.asar`, same
  legal files). x64 only.
- **Unsigned.** Packages submitted to the Store are signed by Microsoft; no certificate is needed or used
  (`CSC_LINK`, `WIN_CSC_LINK` and similar variables are ignored for this build).
- Manifest: Identity Name / Publisher / Publisher display name from Partner Center (below); Application Id = the
  product name without spaces (`Tabele`, `Slova`, `Skripta`, `XMLPrikaz`; also the `.appx` file name:
  `XMLPrikaz-<version>-win-x64-store.appx`); DisplayName = the product name unless overridden; languages `en-US`
  and `bs`; capability `runFullTrust` (an Electron app packaged with the desktop bridge); `MinVersion` 10.0.17763.0
  (Windows 10 1809), `MaxVersionTested` 10.0.26100.0 (Windows 11 24H2); tile background transparent.
- **Version**: package.json `x.y.z` becomes `x.y.z.0` (electron-builder's `getVersionInWeirdWindowsForm` with
  `setBuildNumber: false`; the self-test checks the installed electron-builder still does this). The Store requires
  the fourth part to be 0 and every submission to have a higher version than the last one, so bump `version` in
  package.json before each submission, as for any release. Pre-release versions (`1.0.7-beta.1`) are refused by the
  build, because they would become `1.0.7.0`, the same as `1.0.7`.
- **File types**: exactly the ones the setup.exe registers in the app's `scripts/installer-win.nsh` (Tabele `.xlsx`
  `.xlsm` `.xls` `.csv` `.tsv`; Slova `.docx`; Skripta `.fountain` `.fdx`; XML Prikaz `.xml`), as `uap:FileTypeAssociation` entries. A
  packaged app is only offered under "Open with"; Windows never makes it the default by itself.
- **Tiles and logos**: drawn on every build from the app's `build/icon.png` into `dist/store/resources/appx/` (nothing
  to commit): `StoreLogo` (50×50), `Square44x44Logo` (44×44, plus `targetsize-16/24/32/48/256` plated and
  `altform-unplated`), `SmallTile` (71×71), `Square150x150Logo` (150×150), `Wide310x150Logo` (310×150), `LargeTile`
  (310×310), each at `scale-100`, `scale-200` and `scale-400`; the icon's rounded square (its transparent macOS margin
  cut off) centred on a transparent background (100 % of the Store logo and the 44 px logo, 60 % of the tiles' shorter
  side). electron-builder then indexes them with `makepri` into `resources.pri`. If that step fails, set
  `DOKUMENTI_STORE_PLAIN_ASSETS=1` for the 6 plain 100 % images under the manifest's own names (no `makepri`; they
  look soft on high-DPI screens). *(unverified: the scaled set has not been through makepri yet)*

### In the app: Store copies have no in-app updater

When the app runs from a Store package, Electron sets `process.windowsStore` to `true`; `update-core.js`
`isStoreCopy()` is the one place that decides on it (unit-tested in `update/test.js`). In a Store copy:

- the updater is off entirely (`update-main.js`): no update check requests, no `first` / `daily` count flags, no
  automatic checks, no update window, no "The update was not installed" message, no cleanup of installer downloads,
  no "Check for Updates…" in the Windows Help menu;
- the Help tab has no "Check for updates…" (all four apps; the preload asks `update:in-app` synchronously);
- Settings has no Updates block (`update-settings.js`);
- About shows "Installed from the Microsoft Store" / "Instalirano iz trgovine Microsoft Store" under the version;
- `app.setAppUserModelId()` is not called (the package gives the app its identity; a different one would split its
  windows from the Start-menu entry and taskbar pin) *(unverified on Windows)*.

Report a problem, Request a feature and the diagnostics opt-in work as in every other copy. The Mac app and the
setup.exe / zip copies are unchanged.

### One-time: the identity values from Partner Center

1. Partner Center → Apps and games → **New product** → MSIX or PWA app, and reserve the name (one product per app:
   Tabele, Slova, Skripta, XML Prikaz). If a name is taken and you reserve another one (e.g. "Tabele – Excel files"), that exact
   reserved name must become the package's DisplayName (`displayName` below).
2. For each app: **(app) → Product management → Product identity**. Copy:
   - `Package/Identity/Name` → `identityName` (different per app, e.g. `12345OMNITASKdoo.Tabele`)
   - `Package/Identity/Publisher` → `publisher` (`CN=…`, the same for all apps)
   - `Package/Properties/PublisherDisplayName` → `publisherDisplayName` (the same for all apps)
   The page also shows the Package Family Name (PFN), the Package SID and the Store ID; the build does not need them.
3. Put them in **`dokumenti-ui/store-identity.json`** (git-ignored; never commit it — the values are not secret, but
   they are account-specific): copy `dokumenti-ui/store-identity.example.json` and replace every `PASTE…` value.
   ```json
   {
     "publisher": "CN=…",
     "publisherDisplayName": "…",
     "apps": {
       "tabele": { "identityName": "…", "displayName": "Tabele" },
       "tekst": { "identityName": "…", "displayName": "Slova" },
       "skripta": { "identityName": "…", "displayName": "Skripta" }
     }
   }
   ```
   Or set them in the environment for one build (the environment wins over the file):
   `DOKUMENTI_STORE_IDENTITY_NAME`, `DOKUMENTI_STORE_PUBLISHER`, `DOKUMENTI_STORE_PUBLISHER_DISPLAY_NAME`, optionally
   `DOKUMENTI_STORE_DISPLAY_NAME`; `DOKUMENTI_STORE_IDENTITY_FILE` points at a JSON file elsewhere.
   A missing value, a value still containing `PASTE`, an identity name that is not 3–50 letters, digits, dots or
   dashes, or a publisher that does not start with `CN=` stops the build before anything is packaged, with a message
   that names the value and where it comes from.

### Building the package (on the Windows PC)

Prerequisites: Windows 10 or 11 x64; Node.js 22 or later **with npm 11** (the lockfiles are written by npm 11; Node 22
ships npm 10, whose `npm ci` refuses Slova's lockfile with "Missing: @napi-rs/canvas@1.2.1 from lock file", an
optional peer of konva inside superdoc; run `npx -y npm@11 ci` instead of `npm ci`, nothing is installed globally; do
not run `npm install` with npm 10 either, it rewrites the lockfile); a checkout of this repository (the app folder with
`../dokumenti-ui` next to it); `dokumenti-ui/store-identity.json` filled in (above). Network access on the first run:
the Windows Electron (@electron/get) and electron-builder's Windows SDK tools (`makeappx.exe`, `makepri.exe`, in its
winCodeSign bundle) are downloaded into the user's caches (`%LOCALAPPDATA%\electron\Cache`,
`%LOCALAPPDATA%\electron-builder\Cache`); nothing is installed system-wide.

```powershell
cd tabele            # or tekst (Slova), skripta
npx -y npm@11 ci     # npm 11: see Prerequisites (plain `npm ci` if `npm -v` already says 11)
npm test
npm run store:win -- --dry-run   # optional: identity, version, file types, tile images, electron-builder config; no packaging (works on any OS)
npm run store:win                # dist\Tabele-<version>-win-x64-store.appx
```

`npm run store:win` = `node scripts/build.js --win --store`: checks the version and the identity values, packages
`dist\<App>-win32-x64` as `npm run build:win` does (notices, legal files, build number), draws the tiles, runs
electron-builder's AppX target on that folder and prints the package's path, size and sha256. electron-builder's own
logs stay in `dist\store\out\`. On macOS (or without the identity values) it stops before packaging.

### Submitting (Partner Center)

Partner Center: `https://partner.microsoft.com/dashboard` → Apps and games → the app. A new product has six sections;
all must show "Complete" before **Submit for certification** works. Order that works: Pricing, Properties, Age
ratings, **Packages**, then Store listings (the listings page does not open until a package is uploaded, because the
languages come from the package), then Submission options.

- **Pricing and availability**: free (base price: pick a currency, retail price 0); all markets.
- **Properties**: category **Productivity**; "collects personal information": Yes, with privacy policy URL
  `https://dokumenti.omnitask.ba/privacy` (the opt-in diagnostics and the problem report form); website / support
  contact `https://dokumenti.omnitask.ba`.
- **Age ratings**: the IARC questionnaire, app type "All Other App Types", every question answered "No". The last
  step asks to accept the IARC terms before saving; answers are lost if the page is left before Save.
- **Packages**: drag in `dist\<App>-<version>-win-x64-store.appx` as built (unsigned) and wait for "Validated".
  Device family: Windows 10/11 Desktop (ticked automatically). Make sure you are on the right app's page: a package
  dropped on another app's page fails validation there and has to be removed. The warning "restricted capabilities
  require approval: runFullTrust" is expected; it is answered in Submission options.
- **Store listings**: English (en-US) and Bosnian (bs); the manifest declares both, so both are required. Texts:
  `dokumenti-ui/docs/STORE-LISTING.md` (description, up to 7 features, short description, keywords, copyright,
  developed by). Keywords: at most 7, 21 words in all. Screenshots: PNG, 1920×1080 works (1366×768 or larger); four
  per language were used. Upload them one at a time and wait for each thumbnail; several at once were only partly
  accepted. Leave "What's new" empty on a first submission.
- **Submission options**: publish as soon as it passes certification. **Restricted capabilities**: the `runFullTrust`
  justification from `STORE-LISTING.md`. The field keeps only the first 500 characters; use the short version.
- Notes for certification: the app needs no account or sign-in; it works offline.

Certification of the first submissions took under two days (submitted 2026-12-09, live 2026-12-11). Microsoft mails
the result to the account's address.

### Submitting an update

For every new version, after `npm run store:win` on the Windows PC:

1. Partner Center → the app → **Update** (starts a new submission that copies everything from the last one).
2. **Packages**: upload the new `.appx` and remove the old one. The package version must be higher than the
   published one.
3. **Store listings**: fill "What's new in this version" in both languages; change other texts or screenshots only
   if the app changed (keep `STORE-LISTING.md` in step).
4. **Submit for certification.**

**Scripted (Store submission API)**: `dokumenti-ui/scripts/store-submit.js` does the same steps without the browser.
Always run the dry run first; it only reads (GET) and prints the plan: the published package and version, the new
package (file, size, sha256, version, identity and publisher from its manifest), which packages are marked for
removal, each listing language with the "What's new" text it gets, and any pending submission. It refuses (exit 2)
if a submission is pending, the version is not higher, the identity or publisher differs from the product, or a
listing language has no text.

```
MSSTORE_ENV_FILE=<file with the credentials> node dokumenti-ui/scripts/store-submit.js --app <tabele|slova|skripta|xmlviewer> \
  --package <app>/dist/<App>-<version>-win-x64-store.appx --notes-en "<What's new>" --notes-bs "<Šta je novo>" --dry-run
```

If the plan is right, run the same command with `--commit` instead of `--dry-run`: it creates the submission (a
clone of the last published one), adds the new package, marks the old one for deletion, sets "What's new" in every
listing language and nothing else, uploads the package, commits, and waits until the commit is processed (exit 0:
`PreProcessing` or later; 5: `CommitFailed`, errors printed). If a step fails after the submission was created
(exit 4), the submission is left in place and its id is printed; delete it in Partner Center (or with the API
`DELETE`) and run again. A submission created through the API should not be edited in Partner Center: after that the
API can no longer commit it. The manual steps above remain the fallback.

### Checking the status (Store API)

```
MSSTORE_ENV_FILE=<file with the credentials> dokumenti-ui/scripts/store-status.sh
```

Read-only. It prints, per app, the pending submission and its status (`PreProcessing`, `Certification`, `Release`,
`CertificationFailed`, … with errors and certification reports); "pending=none" with a published submission id means
the last submission is live. The credentials file is a plain `KEY=value` file outside the repository with
`MSSTORE_TENANT_ID`, `MSSTORE_CLIENT_ID` and `MSSTORE_CLIENT_SECRET`: a Microsoft Entra application that Partner
Center → Account settings → User management → Microsoft Entra applications lists with the Manager role. Never commit
it. The API works on an app only after its first submission was made in Partner Center.

### Pre-submission checklist

- [ ] `version` bumped in package.json and higher than the last Store submission of that app (the package version is
      `x.y.z.0`).
- [ ] `npm test` passes; `npm run store:win` ran on Windows without warnings about identity values.
- [ ] **Windows App Certification Kit** (part of the Windows SDK, if installed): run it on the package, e.g. from an
      administrator PowerShell
      `& "${env:ProgramFiles(x86)}\Windows Kits\10\App Certification Kit\appcert.exe" test -appxpackagepath <path>.appx -reportoutputpath $env:TEMP\wack.xml`
      (or the "Windows App Cert Kit" app → "Validate Store App"). Fix failures; read warnings. *(unverified: whether
      WACK accepts an unsigned package or needs it installed/signed first; if it refuses, test the test-signed copy
      from option 3 below)*
- [ ] **Install it locally and try it.** A package must normally be signed to install. Options for the unsigned build
      (Developer Mode on: Settings → System → For developers → Developer Mode):
      1. *Loose-file registration* (no certificate): unpack the .appx (a ZIP archive) and register its manifest:
         ```powershell
         Copy-Item dist\Tabele-1.0.6-win-x64-store.appx $env:TEMP\tabele-store.zip
         Expand-Archive $env:TEMP\tabele-store.zip $env:TEMP\tabele-store -Force
         Add-AppxPackage -Register $env:TEMP\tabele-store\AppxManifest.xml
         ```
         The unpacked folder must stay where it is while the app is registered.
      2. `Add-AppxPackage -AllowUnsigned` (Windows 11) only installs unsigned packages whose Publisher contains
         `OID.2.25.311729368913984317654407730594956997722=1`; the Store identity does not, so use 1 or 3.
      3. *Test-sign a copy*: a self-signed code-signing certificate whose subject is exactly the `publisher` value
         (`New-SelfSignedCertificate -Type Custom -Subject "<publisher>" -KeyUsage DigitalSignature
         -CertStoreLocation Cert:\CurrentUser\My -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3",
         "2.5.29.19={text}")`), trusted in Local Machine → Trusted People, then `signtool sign /fd SHA256 /a /f
         <cert>.pfx /p <password> <copy>.appx` and `Add-AppxPackage <copy>.appx`. Never upload the test-signed copy.
      Remove it afterwards: `Get-AppxPackage *Tabele* | Remove-AppxPackage` (or Settings → Apps).
      *(unverified: all three were not tried with these packages)*
- [ ] In the installed Store copy: it starts from the Start menu; the Help tab shows Report a problem, Request a
      feature and About (no Check for updates…); the Windows Help menu has no Check for Updates…; Settings has no
      Updates block but has Diagnostics; About says "Installed from the Microsoft Store"; a file of each type opens
      through right-click → Open with, and the default app for that type has not changed; the taskbar button groups
      with the pinned Start entry. No request to `/api/updates/` reaches the server (its logs) *(optional)*.
- [ ] Settings of a Store copy are kept apart from a setup.exe copy on the same PC: Windows redirects a packaged app's
      writes under `%APPDATA%` to `%LOCALAPPDATA%\Packages\<PFN>\LocalCache\Roaming\` *(unverified for these apps)*.

## Mac App Store (pilot: XML Prikaz)

XML Prikaz, Tabele, Slova and Skripta (all four submitted for review) have a Mac
App Store build (`npm run store:mac` in `xmlviewer/`, `tabele/`, `tekst/`, `skripta/`). The build is `scripts/build.js --mas`, which uses the shared `../dokumenti-ui/scripts/store-mac.js`
(app-agnostic: name, file base, package.json `bundleId` and version come from the app). Examples below use XML Prikaz;
for Tabele read `Tabele` / `app.omnitask.Tabele` (`dist/Tabele-mas-universal/Tabele.app`, `dist/Tabele-<version>-mas.pkg`),
for Slova `Slova` / `app.omnitask.Tekst` (`dist/Slova-mas-universal/Slova.app`, `dist/Slova-<version>-mas.pkg`),
for Skripta `Skripta` / `app.omnitask.Skripta` (`dist/Skripta-mas-universal/Skripta.app`, `dist/Skripta-<version>-mas.pkg`).
Nothing in it uploads, notarises or contacts Apple; the direct download release (`npm run release`) is unchanged.

### What it builds

- `dist/XML Prikaz-mas-universal/XML Prikaz.app`: Electron's **Mac App Store variant** (`@electron/packager` with
  `platform: 'mas'`; it has no Squirrel and no crash reporter, and `process.mas` is `true` in it), universal
  (arm64 + x86_64; `--arm64` for arm64 only). Info.plist as in the direct-download app (bundle id, version, build
  number, copyright, `LSApplicationCategoryType` productivity, `LSMinimumSystemVersion` from Electron, `.xml` as
  Viewer / Alternate), plus `ElectronTeamID` and `ITSAppUsesNonExemptEncryption` = false (HTTPS only).
- Signed with `@electron/osx-sign` (the signer `@electron/packager` itself depends on; Electron's Mac App Store
  Submission Guide uses it): the **Apple Distribution** identity, the App Store provisioning profile embedded as
  `Contents/embedded.provisionprofile`, no hardened runtime. Entitlements:
  - the app: `build/entitlements.mas.plist` (app-sandbox, files.user-selected.read-write, files.bookmarks.app-scope,
    network.client) plus, written to `dist/mas/entitlements.app.plist`, `com.apple.security.application-groups`
    `[22FX9VSZ3M.app.omnitask.XMLPrikaz]`, `com.apple.application-identifier` `22FX9VSZ3M.app.omnitask.XMLPrikaz` and
    `com.apple.developer.team-identifier` `22FX9VSZ3M`;
  - every helper, the login helper and the framework: `build/entitlements.mas.inherit.plist` (app-sandbox + inherit).
  The script then checks the signature (`codesign --verify --deep --strict`), the signed entitlements of the app and of
  every helper, the embedded profile and the architectures.
- `dist/XMLPrikaz-<version>-mas.pkg`: `productbuild --component … /Applications --sign "<installer identity>"`, checked
  with `pkgutil --check-signature`. This is the file for App Store Connect. The `.app` inside does **not** run on this
  Mac: an Apple-distribution-signed app only runs once installed from the Mac App Store.

### Inputs (set up on 2026-12-17)

1. **App Store Connect API key** "Dokumenti App Store": key id `86WJ2A4LB9`, issuer id
   `e4abaeb3-8e16-4b3d-a3b2-61404621957c`, private key at `~/.appstoreconnect/private_keys/AuthKey_86WJ2A4LB9.p8`.
   Used for upload, listing and submission.
2. **Certificates** in the login keychain (check with `security find-identity -v -p basic`): app signing with
   `Apple Distribution: OMNITASK d.o.o. Sarajevo (22FX9VSZ3M)`; the installer with
   `3rd Party Mac Developer Installer: OMNITASK d.o.o. Sarajevo (22FX9VSZ3M)` (expires 2027-12-17).
3. **App identifier** `app.omnitask.XMLPrikaz` and the provisioning profile "XML Prikaz Mac App Store" at
   `~/.appstoreconnect/profiles/XMLPrikaz_MAS.provisionprofile` (expires 2027-12-14). Pass it as
   `DOKUMENTI_MAS_PROFILE=<path>` or `--profile <path>`; without either, the build uses the newest fitting profile in
   `~/Library/MobileDevice/Provisioning Profiles` or Xcode's `~/Library/Developer/Xcode/UserData/Provisioning Profiles`.
   The build refuses a profile that is not macOS, not for this app id and team, expired, or a development / Developer
   ID profile.
4. **App Store Connect app record**: Apple ID `6848573804`, SKU `xmlprikaz-mac`.

For each further app: register the bundle id and create a `MAC_APP_STORE` profile (both possible through the API with
this key), and create the app record in the App Store Connect web page (the API cannot create apps).

**Tabele (not created yet):** App ID `app.omnitask.Tabele` (explicit, macOS; capabilities as for XML Prikaz), a
"Mac App Store Connect" profile for it with the Apple Distribution certificate (pass it as
`DOKUMENTI_MAS_PROFILE=~/.appstoreconnect/profiles/Tabele_MAS.provisionprofile`), and the app record (suggested SKU
`tabele-mac`). `npm run store:mac -- --dry-run` in `tabele/` on 2026-12-18: both certificates found, only the profile
missing.

**Slova (not created yet):** App ID **`app.omnitask.Tekst`** (the bundle id Slova has kept since it was called Tekst:
the direct-download app, its settings folder and the update key use it; explicit, macOS; capabilities as for XML
Prikaz), a "Mac App Store Connect" profile for it with the Apple Distribution certificate (pass it as
`DOKUMENTI_MAS_PROFILE=~/.appstoreconnect/profiles/Slova_MAS.provisionprofile`), and the app record named Slova
(suggested SKU `slova-mac`). `npm run store:mac -- --dry-run` in `tekst/` on 2026-12-18: both certificates found, only
the profile missing.

**Skripta (not created yet):** App ID `app.omnitask.Skripta` (explicit, macOS; capabilities as for XML Prikaz), a
"Mac App Store Connect" profile for it with the Apple Distribution certificate (pass it as
`DOKUMENTI_MAS_PROFILE=~/.appstoreconnect/profiles/Skripta_MAS.provisionprofile`), and the app record (suggested SKU
`skripta-mac`). `npm run store:mac -- --dry-run` in `skripta/` on 2026-12-18: both certificates found, only the profile
missing. App Privacy in App Store Connect: Skripta's AI summaries send user content (scene text, a script sample) to a
third party (Anthropic) when the user turns them on; answer the questionnaire accordingly.

Optional, for a sandbox test with the store's full entitlements: a **macOS App Development** provisioning profile for
`app.omnitask.XMLPrikaz` that lists this Mac (System Information → Hardware → Provisioning UDID), passed as
`DOKUMENTI_MAS_DEV_PROFILE`.

Other inputs: `DOKUMENTI_TEAM_ID` (default 22FX9VSZ3M); `DOKUMENTI_MAS_APP_IDENTITY`, `DOKUMENTI_MAS_INSTALLER_IDENTITY`,
`DOKUMENTI_MAS_DEV_IDENTITY` (SHA-1 or full name) only when several identities of one kind are in the keychain.

### Commands

```bash
cd xmlviewer
npm run store:mac -- --dry-run              # checks every input, prints the Info.plist additions and entitlements
DOKUMENTI_MAS_PROFILE=~/.appstoreconnect/profiles/XMLPrikaz_MAS.provisionprofile npm run store:mac
                                            # universal .app + signed .pkg
npm run store:mac:sandbox-test              # arm64 sandboxed copy signed with Apple Development, no .pkg
```

A missing certificate or profile stops the build before anything is packaged, with `missing:` / `fix:` lines (as
`npm run release` does); the exit code is 1. The script embeds the profile as 0644 and fails if any file in the app is
owner-only (Apple rejects those with error 90255).

### Sandbox test (runs on this Mac)

`npm run store:mac:sandbox-test` builds `dist/XML Prikaz-mas-arm64/XML Prikaz.app` from the same MAS variant and
entitlements, signed with the `Apple Development: …` identity and **without** a secure timestamp. Without a development
profile it leaves out the two keys only a profile can grant (`com.apple.application-identifier`,
`com.apple.developer.team-identifier`); the sandbox, the application group and the other entitlements are the store's.
Run it with `open -n "dist/XML Prikaz-mas-arm64/XML Prikaz.app"`. Its data is in
`~/Library/Containers/app.omnitask.XMLPrikaz/` and `~/Library/Group Containers/22FX9VSZ3M.app.omnitask.XMLPrikaz/`
(delete both to start afresh; they are separate from the direct-download copy's `~/Library/Application Support/XML
Prikaz`).

Tested on 2026-12-17 (macOS 27.0.1, Electron 45.5.0, no profile): built, signed and verified; one launch ran
sandboxed (`AppSandbox request successful` for the app, the renderer, the GPU and network helpers), created its
container and group container, logged no errors and no file sandbox denials, and quit on SIGTERM.

Tabele, tested on 2026-12-18 (macOS 27.0.1, Electron 45.5.0, no profile): built, signed and verified (4 helpers with
sandbox + inherit), then its Mac App Store smoke run once, started through LaunchServices so the file arrives as from
the Finder: `open -n -g -W --stdout <log> -a dist/Tabele-mas-arm64/Tabele.app <dir>/tabele-smoke-mas.xlsx --args
--smoke-test` (a copy of `sample.xlsx`). Result `SMOKE OK`: sandboxed (container `app.omnitask.Tabele`), the file's
folder refused a new file (EPERM), Save in place wrote the edit (read back, same inode), Export as PDF, updater off,
About's install source, access released with the window. The log showed the container set up by `secinitd` and no
`deny` lines for Tabele (the expected EPERM of the probe was not logged either, so the log alone proves little).
**Not tested** for Tabele: anything through the Open / Save dialogs (bookmarks, Open Recent after a restart, Save As,
Print with the system dialog), which needs a person at the dialogs — do it before the first submission as below.

Slova, tested on 2026-12-18 (macOS 27.0.1, Electron 45.5.0, no profile): built, signed and verified (4 helpers with
sandbox + inherit), then its Mac App Store smoke run (`tekst/src/main/smoke-mas.js`) once through LaunchServices with a
copy of `sample.docx` and an `.rtf`: `open -n -g -W --stdout <log> -a "$PWD/dist/Slova-mas-arm64/Slova.app"
<dir>/tekst-smoke-mas.docx <dir>/tekst-smoke-mas.rtf --args --smoke-test`. Result `SMOKE OK` in 8 s: sandboxed
(container `app.omnitask.Tekst`), no lock / save-all / self-rename, updater off, About's install source,
`/usr/bin/id -F` gave the full name inside the sandbox, the .rtf opened through `/usr/bin/textutil` (also directly on
the Finder-granted file: a child process inherits the grant; the app still converts a copy in its temporary folder),
the folder refused a new file (EPERM), Save in place (same inode, the edit there after reopening), Export as PDF,
access released with the window. No `deny` lines for Slova in the log. **Not tested** for Slova, as for Tabele: the
Open / Save dialogs (bookmarks, Open Recent after a restart, Save As, Save of an untitled or converted document),
Insert ▸ Image's file chooser and Print with the system dialog — by hand before the first submission.

Skripta, tested on 2026-12-18 (macOS 27.0.1, Electron 45.5.0, no profile): built, signed and verified (4 helpers with
sandbox + inherit), then its Mac App Store smoke run once, the same way: `open -n -g -W --stdout <log> -a
dist/Skripta-mas-arm64/Skripta.app <dir>/skripta-smoke-mas.fountain --args --smoke-test` (a copy of `sample.fountain`).
Result `SMOKE OK`: sandboxed (container `app.omnitask.Skripta`), no lock and no save-all, updater off, About's install
source, no AI request possible from a test run, the file's folder refused a new file (EPERM), Save in place wrote the
edit (read back, same inode), Export as PDF, access released with the window. The log showed no `deny` lines for Skripta
(nor any other line about it). **Not tested** for Skripta: the Open / Save dialogs (bookmarks, Open Recent after a
restart, Save As, Print), a file dropped on the window (does the drop's grant allow writing? if not, Save falls back to
the Save dialog), and a real AI request from the sandboxed copy (network.client) — do them before the first submission.

The by-hand Open / Save dialog tests listed as not tested above passed for Tabele, Slova and Skripta on 2026-12-21
(see "Submitting"); a file dropped from the Finder is still untested.

Before each submission, by hand in the sandbox test copy: File ▸ Open (through the dialog), check the file shows,
quit, start again, File ▸ Open Recent opens the same file. This passed on 2026-12-17. **Not tested**: drag and drop
onto the window, opening from the Finder, sending diagnostics from the sandboxed copy, and anything with a development
profile. No other XML Prikaz copy may run during the test (same bundle id). The store-signed copy itself cannot be
started on this Mac.

### In the app: Mac App Store copies

- `update-core.js isStoreCopy()` is true for `process.mas === true` (as for `process.windowsStore` on Windows): no
  update checks, no count flags, no update window, no "Check for Updates…" in the app menu or the Help tab, no Updates
  block in Settings. Opt-in diagnostics and the report form stay. About says "Installed from the Mac App Store" (never
  the Microsoft Store).
- XML Prikaz (`src/main/main.js`, `src/main/bookmarks.js`): the Open dialog asks for security-scoped bookmarks, kept in
  settings.json `bookmarks` next to Open Recent, and a file from Open Recent is read between
  `app.startAccessingSecurityScopedResource` and its stop function. Electron makes bookmarks only through the Open
  (and Save) dialog, so files that came by double-click, drag and drop or the Dock go on the system's recent list
  (Dock menu) but not on the in-app Open Recent. No single-instance lock (LaunchServices keeps one instance; a lock
  that fails inside the sandbox would quit every start). The page never sees the bookmarks.
- Tabele (`src/main/main.js` `MAS`, shared `dokumenti-ui/mas/mas-files.js`, copied into `src/main/generated/`): an
  editor writes later, not only reads once, so:
  - **Save writes in place** (`Book.save(file, { inPlace: true })`): the whole file is built in memory, then written over
    the target in one `fs.writeFileSync` (same inode: the bookmark, Finder tags and permissions stay). No temporary file
    next to it (the folder is not granted), none in the container either (a copy from there over the target is not
    safer than writing the finished bytes). A failure while building leaves the target untouched; a failure during the
    write itself (disk full, volume gone) can leave it incomplete, and the document stays unsaved in its window.
  - **Access held while a document is open**: the Open and the Save dialog both ask for bookmarks; `openPath` starts the
    bookmark's access (the dialog's, or the one Open Recent kept) before reading and the document holds it
    (`createAccess().hold`); Save As replaces it with the new file's; it stops when the window closes and at quit.
  - **Open Recent by bookmarks** (`recentVisible`, `withAccess` around the existence check), never `fs.existsSync` alone.
    settings.json `bookmarks` exists only in a MAS copy and is never sent to, or accepted from, a page.
  - **No single-instance lock and no `--save-all-and-quit`**; updater off, About as above.
  - **Untitled documents**: never saved without a dialog. save-all (only the updaters and the installer call it, and
    neither exists in a MAS copy) saves only `.xlsx` files in place and reports the rest (`savetarget.js` `mas: true`).
    Closing or quitting asks per unsaved document, with the Save dialog, which in a MAS copy is given only the file name
    (not the container's hidden Documents folder) and opens in the folder it last used; Export as PDF the same.
  - Printing: `com.apple.security.print`; print HTML and PDFs are made in the container's temporary folder. The window
    has no drop target (files dropped on the Dock icon come through open-file).
- Slova (`tekst/src/main/main.js` `MAS`, the same shared helpers): as Tabele, with the bytes the renderer exported
  written in place (`save-target.js writeDocx` `inPlace`, instead of `.<name>.tekst-<pid>.tmp` + rename), settings
  `bookmarks` hidden from pages (`settings.forPage` / `forPagePatch`), save-all only in place (`saveTarget` `mas`), no
  Tekst.app → Slova.app self-rename (`legacy.renamePlan` `mas`). `.doc`/`.rtf`/`.odt` are copied into the container's
  temporary folder and converted there by `/usr/bin/textutil`; the author name is `/usr/bin/id -F`, else the account
  name. No drop target on the window (as in every copy); Insert ▸ Image uses Chromium's file chooser (the system grants
  the picked file).

- Skripta (`src/main/main.js` `MAS`, the same shared `mas-files.js`): as Tabele, with:
  - **Save and Export as PDF write in place** (`write-file.js` `writeInPlace` via `writerFor({ mas })`, instead of
    `.name.skripta-<pid>.tmp` + rename); a write refused for lack of access (EPERM / EACCES, e.g. a file dropped on the
    window if the drop granted reading only) asks once with the Save dialog.
  - Bookmarks in the Open and Save dialogs (not in Export as PDF), access held per window and released when it closes and
    at quit, Open Recent by bookmarks (`recentVisible`; settings `bookmarks` pruned with the list, hidden from pages and
    refused from `settings:set`); a file from the Finder, the Dock or a drop on the window gets no bookmark.
  - No lock, no `--save-all-and-quit`; save-all (`save-target.js` `mas`) saves only in place and reports untitled and
    unkept Final Draft scripts; the Save / Export dialogs of an untitled script get only the file name.
  - Skripta's own code starts no child process and makes no `shell.*` call; no autosave, recovery or backup files. The
    shared code's `shell.openExternal` (report form links, allow-listed) opens URLs, which the sandbox allows; the
    updater's `codesign` check never runs with the updater off. Print with `print`.
  - **AI (guideline 5.1.2)**: summaries are off by default; the first suggest command asks first (Enable / Cancel), and
    the dialog and the Settings hint name what is sent (the scene's heading and text and a short sample of the script's
    action and dialogue), to whom (the Dokumenti AI service) and the third-party AI (Anthropic's Claude), and that the
    Dokumenti AI service does not store the scene text or the sample, while Anthropic may keep them for a limited time
    under its terms (link to the privacy policy). Same wording in every copy (en + bs).
- Settings, the diagnostics queue and temporary files are inside the container (`app.getPath` already points there).

### Submitting

Done this way for XML Prikaz 1.0.0 (build 202612170949), submitted on 2026-12-17 (reviewSubmission
`c542ac70-f2bd-49c7-91cd-b07cc6e8a643`) and waiting for review.

Tabele (Apple ID 6849051172, SKU `tabele-mac`), Slova (6849057445, `slova-mac`, App Store name "Slova: Word Processor",
Croatian "Slova: obrada teksta") and Skripta (6849051601, `skripta-mac`): app records created on 2026-12-18; their
listings (texts, categories, age rating, price, availability without China mainland, review detail with the same
contact as XML Prikaz, screenshots) were set through the API the same day, from `<app>/docs/APP-STORE-LISTING.md` and
`<app>/docs/appstore/`. Builds (Tabele 1.0.7 and Slova 1.1.1 uploaded on 2026-12-18) and App Privacy (answers in each
listing file) followed. Skripta since then: 1.1.3 build 202612181046 uploaded on 2026-12-18; 1.1.4 build 202612211102 uploaded on
2026-12-21 (validated, processed VALID) and attached to the macOS version (now 1.1.4, PREPARE_FOR_SUBMISSION) with the
App Review notes from its listing file.

**Submitted on 2026-12-21** through the API (step 5 below), each waiting for review, release after approval:
Tabele 1.0.7 build 202612180916 (reviewSubmission `4778c47d-c2e7-4ecd-a4b8-bd58d719c51f`), Slova 1.1.1 build
202612180919 (`50e9e4a0-a3f2-4683-9bb9-66c21e859767`), Skripta 1.1.4 build 202612211102
(`e28bc676-ae6a-42f9-b032-725eb8912cb4`). The Tabele and Slova builds were attached to their versions that day; export
compliance (`usesNonExemptEncryption` false), content rights (no third-party content), age rating, copyright and review
detail were already set as for XML Prikaz. By-hand sandbox test of all three passed the same day: Open, Save in place,
Save As, the Print dialog, Open Recent after a restart; Slova's Insert ▸ Image; Skripta's real AI request. **Not tested
by hand**: a file dropped from the Finder.

**Tabele 1.0.8** (2026-12-23): build 202612231144 uploaded (VALID); the 1.0.7 submission `4778c47d-…`, still waiting
for review, was cancelled (the version went to DEVELOPER_REJECTED), the same version record renamed 1.0.8 with the new
build attached, and submitted again: reviewSubmission `69ad443b-d8ee-4260-8b89-535b21fc22b6`, WAITING_FOR_REVIEW.
Export compliance came from the build's Info.plist (`usesNonExemptEncryption` already false; setting it again is refused
with 409). Before the upload the sandbox test copy's automated smoke passed; the by-hand dialog test was not repeated.

1. Sandbox test (above), then `npm run store:mac` with the profile → `dist/XMLPrikaz-<version>-mas.pkg`.
2. Validate, then upload:
   ```bash
   xcrun altool --validate-app -f dist/XMLPrikaz-<version>-mas.pkg -t macos \
     --apiKey 86WJ2A4LB9 --apiIssuer e4abaeb3-8e16-4b3d-a3b2-61404621957c
   xcrun altool --upload-app   -f dist/XMLPrikaz-<version>-mas.pkg -t macos \
     --apiKey 86WJ2A4LB9 --apiIssuer e4abaeb3-8e16-4b3d-a3b2-61404621957c
   ```
3. Listing through the API: texts in `xmlviewer/docs/APP-STORE-LISTING.md`, screenshots in `xmlviewer/docs/appstore/`
   (made with the app's `--store-shots` mode, 1280x800 window → 2560x1600). Apple has no Bosnian: the Bosnian text goes
   under Croatian (`hr`). App Privacy answers and the App Review contact details can only be entered in the web page.
4. Availability: leave **China mainland** out. With it included, submission is blocked by two compliance forms
   (security assessment, AI-generated content declaration).
5. Submit through the API: create a `reviewSubmission` (platform `MAC_OS`), add the `appStoreVersion` as a
   `reviewSubmissionItem`, then PATCH the submission with `submitted: true`. The review detail needs
   `demoAccountRequired: false`.
6. Afterwards delete the `dist/` output and the sandbox test copy. The sandbox container under `~/Library/Containers`
   cannot be deleted from the shell (macOS protects it).

### Pre-submission checklist

- [ ] `npm test` passes; `npm run store:mac -- --dry-run` lists no `missing:`.
- [ ] Sandbox test copy: File ▸ Open an .xml from Documents and from an external disk; drop one on the window and on
      the Dock icon; double-click one in the Finder (Open With); quit, start again, open it from File ▸ Open Recent;
      Help ▸ Report a problem sends; About shows "Installed from the Mac App Store"; no "Check for Updates…" anywhere.
- [ ] `CFBundleVersion` is the UTC build number `YYYYMMDDHHmm` (12 digits). App Store Connect requires it to increase
      for every upload of a version; the 12-digit number was accepted for 1.0.0.
- [ ] The app's licence is GPL-3.0-only. OMNITASK holds the copyright of the app's own code, so it can publish it under
      Apple's terms; any outside contribution needs the contributor's agreement first. Business decision, not a build
      step.

### Further apps

Tabele, Slova and Skripta are done (above); a further app follows them. Each app needs `build/entitlements.mas.plist` (Tabele's, with the app's comment;
`print` only if it prints) and `build/entitlements.mas.inherit.plist` (unchanged), a `--mas` branch in
`scripts/build.js` (`packageApp({ arch, publicRelease, platform, extendInfo })`, `storeMac().run({ appName, fileBase,
root, pkg, packageApp })`, entitlements files kept out of the app), `store:mac` / `store:mac:sandbox-test` in
package.json, `mas/mas-files.js` in its `scripts/sync-ui.js` MAIN_FILES, and in `src/main/main.js` the Tabele items:
in-place saving, bookmarks in Open and Save, access held per window, Open Recent by bookmarks (settings `bookmarks`,
hidden from pages), no lock / no save-all-and-quit, no dialog-less save of untitled documents, no default save folder in
the container, and:

- **Saving** in place in a MAS copy: the finished bytes over the target, as Tabele's `Book.save` `inPlace`, Slova's
  `writeDocx` `inPlace` and Skripta's `write-file.js` `writeInPlace` (no temporary file next to it).
