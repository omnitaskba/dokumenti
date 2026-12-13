# Skripta shared format library

## Contract deviations and interpretations (read first)

1. **Dual dialogue lines (`paginate`).** A side-by-side row is still exactly one entry in `page.lines`.
   That entry is the left-column line with `dualSide: 'left'`. The right-column line on the same row
   hangs off it as `line.right` (`{ blockIndex, type, runs, col, dualSide: 'right' }`). When the left
   column is shorter, the row's entry is a blank placeholder (`blockIndex -1, type 'blank'`) with
   `dualSide: 'left'` and a `right`. Renderers draw `line`, then `line.right` if it exists.
2. **Blank lines** have `type: 'blank'`, `blockIndex: -1`, `runs: []`, `col: 0`. Generated `(MORE)` and
   `NAME (CONT'D)` lines have `type: 'character'`, `blockIndex: -1` and `generated: 'more' | 'contd'`.
3. **Lines per page.** 55 on Letter, as specified. Computed as `floor((height - top - bottom) * 6) + 1`,
   which counts baselines inclusively. The same formula gives 59 on A4. The last line's box ends 1/6in
   inside the nominal 1in bottom margin.
4. `paginate()` also returns `paper` and `linesPerPage`. `stats.scenes` uses them.
5. **Parentheticals** store their parentheses in the text (`'(beat)'`), as Final Draft does. The Fountain
   serializer adds parentheses if they are missing.
6. **Multi-line blocks** hold `\n` inside run text (action paragraphs, dialogue, lyrics, centered lines).
   Fountain keeps them. FDX writes one paragraph per line, so the lines come back as separate blocks.
7. **`shot`** has no Fountain syntax, so the Fountain serializer writes it as action, forced with `!` when needed.
   Dialogue that is not preceded by a character, which the Fountain parser never produces, is written as forced action.
8. **FDX:** sections, synopses and notes are not written, and no `<ScriptNote>` is emitted. A `page_break`
   sets `StartsNewPage="Yes"` on the next paragraph. A trailing break, or two breaks in a row, is written as an
   empty Action paragraph with `StartsNewPage`, which import turns back into a page break only.
   The title page is written as centered title, credit, author and source; left-aligned
   `[Key] value` lines for the `extra` entries, then the contact lines; version (as `Version <v>` unless it already
   starts with Version/Verzija) and draft date right-aligned. Import reads a lower-block line starting with
   Version/Verzija as the version (stripping the `Version ` it wrote). Importing a title page is heuristic.
9. **`stats.locations(doc)`** returns `[{ name, scenes, prefixes:['INT.'...], times:['DAY'...] }]`, sorted by scene count.
   `suggest().locations` contains location names only, without INT./EXT. or the time of day.
10. **Fountain emphasis** never spans a line break. Inline `[[notes]]` stay as literal text in the runs.
   Within a dialogue group, a dialogue line that looks like `(…)` re-parses as a parenthetical. Fountain cannot escape this.
11. A transition does not fit at the bottom of a page. If the preceding element is an action paragraph, the last 2
   lines of a paragraph of 4 or more lines move with the transition. A paragraph of 3 lines or fewer moves whole, unless
   it would leave a scene heading or shot last on the page. For any other preceding element, the transition starts the next page alone.

13. **Scene summaries** (`summary.js`): a scene's summary is the run of `synopsis` blocks directly after its heading,
   one per paragraph. `stats.scenes()` gives `summary` (paragraphs joined with `\n`) and `synopsis` (its first paragraph,
   else the first synopsis in the scene). FDX writes the summary as `<SceneProperties Title=""><Summary>…` inside the
   Scene Heading paragraph and reads it back as synopsis blocks. `treatment.js` lays out the treatment PDF.
14. **AI summaries** (`ai-summary.js`): `sceneText(blocks, i)` is the scene's plain text (heading to the next heading;
   synopses, sections, notes and page breaks left out; CHARACTER, transitions and shots upper case; one blank line
   between elements, none inside a speech); `scriptSample(blocks)` is the request's language sample: the first 1,200
   characters (code points) of the whole script's action and dialogue, one block per line, cut after the last whole word
   ('' when there is none); `sanitizeSummary` treats the service's answer as untrusted text;
   `mapResponse` / `nextStep` / `createQueue` are the request contract and the batch (no network here).
12. **Title page `version`** (`Version:` in Fountain, case-insensitive) is a first-class field, written just before
   `Draft date:`; empty writes nothing.
14. **Fountain blank lines.** `fountain.frame(text)` records the blank lines a file has before its first line, between
   its title page and body, and after its last line (also: no final newline, tabs and spaces on those lines);
   `applyFrame(serialize(doc), frame)` writes them back, which the app does when it saves an opened Fountain file.
   Normalised on save: blank lines between body elements (always exactly one), whitespace-only lines inside the body,
   tabs (read as four spaces), `/* boneyard */` comments (dropped), and title-page values (trimmed; multi-line values
   indented with four spaces).
15. **FDX title page.** Skripta writes the centred blocks with blank-line counts that mark their role (16 blanks, title,
   2 + credit, 1 + author (3 when there is no credit), 4 + source), so its own FDX comes back field for field. Other
   pages are read by order and wording: title, then credit and author (a single block is a credit only if it reads like
   one: "Written by", "by", "Story", "Napisao" …), then a source; Left paragraphs are contact (or `[Key] value` extras),
   Right paragraphs the draft date, a `Version …` line the version.
   Limits: FDX has no keyed title page, so unknown and duplicate title-page keys do not survive a round trip through
   `.fdx` as separate keys. Fountain treats `Author:` and `Authors:` as the same field, so a page with both comes back
   as one multi-line `Author:` (intended; pinned by a test). Other unknown keys come back as `Key: value`.

## Modules
`model.js`, `fountain.js`, `fdx.js`, `layout.js`, `paginate.js`, `stats.js`. They are CommonJS, have no
dependencies and use no Node built-ins, so esbuild can bundle them for the browser.
Run the tests with `node test/shared/run.js`.
