# mac-native: the original native viewer

The first version of the viewer, a small native macOS app in Swift and AppKit (`Sources/XMLViewer/`). The Electron
app in the parent folder (XML Prikaz) was ported from it, and its behaviour (tree, two columns, depth 1–4, search
that filters to matches and their ancestors, Copy / Copy XML / Copy Path, the status-bar path) is the reference the
port was checked against. It is kept for that reason only: it is **not shipped**, not part of any release, and has
none of the Dokumenti parts (Attributes column, Bosnian, About, report form, updater, Windows).

Build (macOS 13 or later, Xcode command-line tools):

```sh
./build.sh   # swift build -c release, assembles .build/XML Viewer.app, signs it ad hoc and copies it to
             # ~/Applications/XML Viewer.app (registered for "Open With"; never made the default app)
```

`swift build` alone builds the executable without installing anything. Bundle id `local.xmlviewer`.
