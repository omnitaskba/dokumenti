# Moving the apps onto the icon pack

State of both apps as read on 2026-12-01 (both were being edited at the time, so line numbers drift; the
names are what matter). Both apps already keep every icon in one registry and reference icons by name only,
so the switch is: load `icons.js` (copied by `scripts/sync-ui.js`), replace the registry calls with
`DokumentiIcons`, rename the few names that differ, delete the local registry.

Common steps for each app:

1. `scripts/sync-ui.js`: add `icons/icons.js` to `FILES` (copy to `src/renderer/generated/icons.js`; the
   byte-for-byte test in `test/run.js` then covers it too). Optionally `icons/sprite.svg`.
2. `index.html`: `<script src="generated/icons.js"></script>` before the app script.
3. Markup: `data-icon="name"` becomes `data-dk-icon="name"`; `fill()` / `hydrateIcons()` becomes
   `DokumentiIcons.hydrate(root)`. Template strings: `DokumentiIcons.svg(name)`.
4. Delete the local registry file and any CSS that styled icon internals (`.faint`, `.thick`, `.dots`): the
   pack's bodies carry no classes and stroke comes from `.dk-icon` / `.dk-iconbtn svg`.

## Tabele

Registry: `src/renderer/icons.js` (`TabeleIcons`, names on the left are its keys; line = line in that file).
Markup users: `src/renderer/index.html:16-25` (`data-icon`), `src/renderer/app.js` (`OPTION_GROUPS`,
`QUICK`, `BORDER_ICON`, menu items at ~411-416).

| Today (Tabele) | Line | Current glyph | Pack name |
|---|---|---|---|
| `file-new` | 20 | page with folded corner | `new` (renamed) |
| `file-open` | 21 | flat folder | `open` (renamed) |
| `save` | 22 | floppy | `save` |
| `save-as` | 23 | floppy + pencil | `save-as` |
| `undo` / `redo` | 24-25 | hooked arrows | `undo` / `redo` |
| `bold` `italic` `underline` `strikethrough` | 27-30 | letter outlines | same names |
| `align-left` `align-center` `align-right` | 32-34 | text lines | same names |
| `align-top` `align-middle` `align-bottom` | 35-37 | lines + arrows | same names |
| `wrap-text` | 38 | lines + return arrow | `wrap-text` |
| `merge-cells` / `unmerge-cells` | 39-40 | table + arrows | same names |
| `borders-all` … `border-right` (8 icons) | 42-49 | grid with faint guides (`.faint`, `.thick`) | same names, incl. `borders-thick-outside`; guides are dotted in the pack |
| `text-color` / `fill-color` | 51-52 | glyph above y=17; bar added by `colorSvg()` | same names; bar: `svg(name, {swatch: css})` (see below) |
| `autosum` `currency` `percent` | 54-56 | Σ, banknote, % | same names |
| `decimals-increase` / `decimals-decrease` | 57-58 | .0 / .00 arrows | same names |
| `thousands` | 59 | 000 | `thousands` |
| `autofit-columns` / `autofit-all-columns` | 61-62 | double arrow / table | same names |
| `cut` `copy` `paste` `clear` | 64-67 | scissors, pages, clipboard, eraser | same names |
| `insert-row` `insert-column` `delete-row` `delete-column` | 68-71 | row/column bar + plus/x | same names (`insert-row` = above, `insert-column` = left; `insert-row-below`, `insert-column-right` also exist) |
| `more` | 73 | three dots (`.dots`, stroke 2.6 in `style.css`) | `more` (dots are circles; drop the `.dots` rule) |
| `chevron-down` | 74 | chevron | `chevron-down` (split-button arrow: add `className: 'dk-icon--sm'` or keep the 10px CSS) |
| `check` | 75 | tick | `check` |
| formula bar `ƒx` (`index.html`, text) | – | text | `function` if it becomes an icon |

Colour split buttons: `TabeleIcons.colorSvg(name, cmd, css)` puts `<rect class="bar" data-for=cmd>` under the
glyph. The pack's equivalent is `DokumentiIcons.svg(name, {swatch: css})`, which appends
`<rect class="dk-icon__swatch" x="3" y="19" width="18" height="3.5" rx="1" style="fill:css">` (outline from
`components.css`). Recolouring: `button.querySelector('.dk-icon__swatch').style.fill = css` instead of the
`.bar[data-for]` lookup, or re-render with a new swatch.

## Tekst: own chrome

Registry: `src/renderer/src/icons.js` (`ICONS`, `icon()`, `hydrateIcons()`). Markup: `src/renderer/index.html`
(`data-icon` at lines 19-45 file bar, 72-76 find bar, 93-95 zoom).

| Today (Tekst) | Line | Current glyph | Pack name |
|---|---|---|---|
| `file-new` | 6 | page + plus | `new` (renamed) |
| `file-open` | 7 | open folder | `open` (renamed) |
| `save` / `save-as` | 8-9 | floppy / floppy + pencil | `save` / `save-as` |
| `print` | 10 | printer | `print` |
| `export-pdf` | 11 | page + down arrow | `export-pdf` |
| `settings` | 12 | three sliders | `settings` (gear; the suite uses one settings glyph) |
| `find` / `replace` | 13-14 | magnifier / swap arrows | `find` / `replace` |
| `chevron-up` / `chevron-down` | 15-16 | chevrons | same names |
| `close` | 17 | x | `close` |
| `match-case` | 18 | Aa | `match-case` |
| `strikethrough` `subscript` `superscript` | 19-21 | letters | same names |
| `paragraph-spacing` | 22 | lines + vertical arrows | `paragraph-spacing` |
| `page-break` | 23 | two page halves + dashes | `page-break` |
| `table` `image` `link` | 24-26 | grid, picture, chain | same names |
| `horizontal-line` | 27 | rule + faint lines (`opacity`) | `horizontal-line` |
| `page-number` `date` | 28-29 | page with 1, calendar | same names |
| `page-size` `orientation-portrait` `orientation-landscape` `margins` | 30-33 | pages, dashed margins (`stroke-dasharray`) | same names |
| `spelling` `word-count` `comment` | 34-36 | A + check, lines, bubble + plus | same names |
| `comments-panel` | 37 | panel with right column | `comments-panel` |
| `track-changes` | 38 | pencil + line | `track-changes` |
| `editing` | 39 | pencil | `edit` (renamed) |
| `accept` / `reject` | 40-41 | tick / x | `accept` / `reject` (circled, so they differ from `check` / `x`) |
| `accept-all` / `reject-all` | 42-43 | double tick / double x | same names |
| `previous` / `next` | 44-45 | chevron left / right | `chevron-left` / `chevron-right` |
| `zoom-in` / `zoom-out` | 46-47 | magnifier ± | same names |
| `more` | 48 | three dots | `more` |

## Tekst: SuperDoc's toolbar

Tekst shows these SuperDoc toolbar items (`src/renderer/src/app.js`, `ui.toolbar.items`): `undo`, `redo`,
`linked-style`, `font-family`, `font-size`, `bold`, `italic`, `underline`, `text-color`, `highlight-color`,
`text-align`, `bullet-list`, `numbered-list`, `indent-decrease`, `indent-increase`, `link`, `image`, `table`,
`table-actions`, `clear-formatting`, `search`. Its glyphs are Font Awesome solid icons (filled), from the
`toolbarIcons` table in `node_modules/superdoc/dist/superdoc.es.js` (~line 3636).

**Finding: yes, they can be replaced through public configuration**, with a few exceptions listed below.
SuperDoc 2.36.0 `ToolbarConfig` (`dist/superdoc/src/core/types/index.d.ts`, ~line 3828):

```ts
/** Trusted inline SVG overrides keyed by public icon id. */
icons?: Readonly<Partial<Record<ToolbarIconId, string>> & Record<string, unknown>>;
```

so the option is **`ui.toolbar.icons`** (the old top-level `toolbarIcons` / `modules.toolbar.icons` are
deprecated aliases). Values are SVG strings. The public ids (`ToolbarIconId`) are mapped to internal keys by
`TOOLBAR_ICON_ALIASES` in `normalizeToolbarOptions()`, then merged over the built-ins by `stringEntries()` in
`makeDefaultItems()` (any string value replaces the built-in for that key; unknown keys pass through, so an
internal key such as `search` also works). Nothing sanitises or rewrites the string.

| SuperDoc item | `ui.toolbar.icons` key | Internal key | FA glyph today | Pack name |
|---|---|---|---|---|
| undo / redo | `undo` / `redo` | same | rotate-left / rotate-right | `undo` / `redo` |
| bold / italic / underline | `bold` / `italic` / `underline` | same | bold / italic / underline | same |
| strikethrough | `strikethrough` | same | strikethrough | `strikethrough` |
| text-color | `text-color` | `color` | font (A) | `text-color` (SuperDoc draws its own colour bar under it) |
| highlight-color | `highlight-color` | `highlight` | highlighter | `highlight` |
| linked-style | `linked-style` | `paintbrush` | paintbrush | `styles` |
| text-align (button) | `align-left` `align-center` `align-right` `align-justify` | `alignLeft` … | align-* | `align-left` … |
| bullet-list / numbered-list | `bullet-list` / `numbered-list` | `bulletList` / `numberedList` | list / list-ol | `list-bullet` / `list-numbered` |
| indent-decrease / -increase | `indent-decrease` / `indent-increase` | `indentLeft` / `indentRight` | outdent / indent | `indent-decrease` / `indent-increase` |
| link | `link` | same | link | `link` |
| image | `image` | same | image | `image` |
| table | `table` | same | table | `table` |
| table-actions | `table-actions` | `tableActions` | table-columns | `table-properties` |
| … insert row above / below | `insert-row-before` / `insert-row-after` | `addRowBefore` / `addRowAfter` | plus | `insert-row` / `insert-row-below` |
| … insert column left / right | `insert-column-before` / `insert-column-after` | `addColumnBefore` / `addColumnAfter` | plus | `insert-column` / `insert-column-right` |
| … delete row / column / table | `delete-row` / `delete-column` / `delete-table` | `deleteRow` … | trash-can | `delete-row` / `delete-column` / `delete` |
| … merge / split cells | `merge-cells` / `split-cell` | `mergeCells` / `splitCell` | arrows | `merge-cells` / `unmerge-cells` |
| … remove borders | `remove-borders` | `deleteBorders` | border-none | `borders-none` |
| … fix tables | `fix-tables` | `fixTables` | wrench | `repair` |
| clear-formatting | `clear-formatting` | `clearFormatting` | text-slash | `clear-formatting` |
| search | `search` (internal key, passes through) | `search` | magnifying-glass | `find` |
| not shown today: copy-format, line-height, page-number, table-of-contents, watermark, ruler, formatting-marks, ai, overflow, track-changes accept/reject, document modes | `copy-format`, `line-height`, `page-number`, `table-of-contents`, `watermark`, `ruler`, `formatting-marks`, `ai`, `overflow`, `track-changes-accept-selection`, `track-changes-reject-selection`, `document-mode-editing` / `-suggesting` / `-viewing` | | | `format-painter`, `line-spacing`, `page-number`, `table-of-contents`, `watermark`, `ruler`, `formatting-marks`, `ai`, `more-vertical`, `accept`, `reject`, `edit` / `track-changes` / `view` |

Wiring (Tekst `editorOptions()`):

```js
const I = window.DokumentiIcons;
const sd = (name) => I.svg(name, { standalone: true });   // see the CSS note below
ui: { toolbar: { /* …existing… */ icons: {
  undo: sd('undo'), redo: sd('redo'), bold: sd('bold'), italic: sd('italic'), underline: sd('underline'),
  strikethrough: sd('strikethrough'), 'text-color': sd('text-color'), 'highlight-color': sd('highlight'),
  'linked-style': sd('styles'), 'align-left': sd('align-left'), 'align-center': sd('align-center'),
  'align-right': sd('align-right'), 'align-justify': sd('align-justify'), 'bullet-list': sd('list-bullet'),
  'numbered-list': sd('list-numbered'), 'indent-decrease': sd('indent-decrease'),
  'indent-increase': sd('indent-increase'), link: sd('link'), image: sd('image'), table: sd('table'),
  'table-actions': sd('table-properties'), 'insert-row-before': sd('insert-row'),
  'insert-row-after': sd('insert-row-below'), 'insert-column-before': sd('insert-column'),
  'insert-column-after': sd('insert-column-right'), 'delete-row': sd('delete-row'),
  'delete-column': sd('delete-column'), 'delete-table': sd('delete'), 'merge-cells': sd('merge-cells'),
  'split-cell': sd('unmerge-cells'), 'remove-borders': sd('borders-none'), 'fix-tables': sd('repair'),
  'clear-formatting': sd('clear-formatting'), search: sd('find'),
} } }
```

CSS caveats (SuperDoc's `dist/style.css`):

- `.superdoc-toolbar svg{fill:currentColor;width:100%;height:100%}` (plus the same `fill` rule under
  `.alignment-buttons`, `.toolbar-table-actions`, `.sd-dropdown-caret`) outranks `.dk-icon`'s `fill:none`
  and would fill the outlines. `svg(name, {standalone: true})` inlines the stroke style, which wins. The
  alternative is a rule in Tekst's `style.css`: `.superdoc-toolbar svg.dk-icon{fill:none}`.
- `.sd-toolbar-icon__icon svg{height:16px}` sizes toolbar icons at 16px (and the colour icon at 14px with
  `margin-top:-3px`). To match the suite's 19px, override `.dk-root .superdoc-toolbar .sd-toolbar-icon__icon`
  and its `svg` to `var(--size-icon)` in Tekst's `style.css`; check the toolbar height after.

**Not replaceable through configuration** (these read SuperDoc's built-in `toolbarIcons` constant, not the
configured table): the dropdown carets (`dropdownCaretDown` / `dropdownCaretUp`), the four icons inside the
alignment dropdown (`AlignmentButtons`, `superdoc.es.js` ~line 15180), the bullet / numbered list-style
menus (`bulletListDisc`, `numberedListDecimal`, …), the colour swatches and their check mark (`colorOption`,
`colorOptionCheck`), and the link popover (`linkInput`, `removeLink`, `openLink`). Only CSS could restyle
those (e.g. hiding the svg and drawing a `mask-image` from `sprite.svg`), which is fragile across SuperDoc
updates; leave them, or replace the whole item with a `ui.toolbar.customItems` entry (its `icon` is also a
trusted SVG string) when it matters. The finding comes from reading SuperDoc 2.36.0's types and bundle; it
was not exercised in a running Tekst.
