'use strict';
// Where the script page goes in the window (pure; tested by npm test). Used by the renderer (app.js, fitDesk).
//
// The page is never cut off at the chosen zoom's 100 %:
//   - the scene panel sits beside the page while the panel and the whole page (at 100 %, with the desk's margins) fit
//     side by side; in a narrower window it floats over the desk (overlay) instead of pushing the page off to the right,
//     and the page moves right into the free room (shift), so the panel covers only what cannot fit (no jump at the
//     breakpoint: just below it the panel covers nothing yet);
//   - when even the whole room is narrower than the page (a window under ~850 px), the page is scaled down to fit it.
// The Treatment view's cards reflow to any width, so with the panel floating they are laid out in the room beside it
// (inset: the whole panel), never under it; with the panel beside them, or hidden, nothing changes.
// The chosen zoom (status bar) multiplies that: 100 % is "as large as fits, at most actual size"; above 100 % the page may
// be wider than the window and scrolls, as the user asked for.

const PX_PER_IN = 96;
const DESK_PAD = 16; // #desk's left / right padding (--space-5 in style.css)

/**
 * workspace: #workspace's width (px); panel: the scene panel's outer width with its margins (px; 0 when it is hidden);
 * scrollbar: the editor's vertical scrollbar width (px; 0 for overlay scrollbars); pageIn: the paper width (inches);
 * zoom: the chosen zoom (1 = 100 %).
 * -> { overlay, fit (0..1: what the page at 100 % is scaled by), scale (the page's CSS zoom = zoom × fit),
 *      shift (px the page moves right in overlay mode; #desk's extra left padding),
 *      inset (px the Treatment view's cards keep clear on the left: the floating panel's width; 0 otherwise) }
 */
function deskFit({ workspace, panel = 0, scrollbar = 0, pageIn, zoom = 1 }) {
  const page = pageIn * PX_PER_IN;
  const overlay = panel > 0 && workspace - scrollbar < panel + page + 2 * DESK_PAD;
  const room = workspace - scrollbar - (panel > 0 && !overlay ? panel : 0) - 2 * DESK_PAD; // for the page itself
  const fit = room >= page ? 1 : Math.max(0.25, Math.floor((room / page) * 1000) / 1000);
  const scale = zoom * fit;
  const shift = overlay ? Math.max(0, Math.min(panel, Math.floor(room - page * scale))) : 0;
  const inset = overlay ? Math.ceil(panel) : 0;
  return { overlay, fit, scale, shift, inset };
}

module.exports = { deskFit, PX_PER_IN, DESK_PAD };
