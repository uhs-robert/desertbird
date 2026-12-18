// The which-key panel's sheet. Pure text, so another host can import it.

const CHAMFER_PX = 8;
const chamfer = (cut: number) =>
  `polygon(${cut}px 0, calc(100% - ${cut}px) 0, 100% ${cut}px, 100% calc(100% - ${cut}px), calc(100% - ${cut}px) 100%, ${cut}px 100%, 0 calc(100% - ${cut}px), 0 ${cut}px)`;

// The sheet holds structure only: place, size, rows, clipping and the corner shapes. Colors, lines, fonts and accents live in the
// ui style's `panels.css`, which the surface adds after this sheet. `.round` and `.chamfer` stay here because `which_key_border`
// picks them and the code computes the clip.
// `.bar`: the status bar replaces the mode badge, so the panel needs no room for it.
export const STYLE = `
.desertfox-whichkey {
  position: fixed; right: 16px; bottom: calc(44px * var(--desertfox-font-scale, 1)); max-width: calc(100vw - 32px);
}
.desertfox-whichkey.bar { bottom: 16px; }
.body { box-sizing: border-box; padding: 14px 14px 8px; overflow: auto; max-height: calc(100vh - 98px * var(--desertfox-font-scale, 1)); }
.round, .round .body { border-radius: var(--desertfox-radius, 6px); }
.chamfer { clip-path: ${chamfer(CHAMFER_PX)}; }
.chamfer .body { clip-path: ${chamfer(CHAMFER_PX - 1)}; }
.title { position: relative; width: fit-content; height: 12px; margin: 0 12px -1px; padding: 0 4px; z-index: 1; }
.chip { box-sizing: border-box; max-width: calc(100vw - 64px); overflow: hidden; text-overflow: ellipsis; padding: 2px 7px; white-space: nowrap; }
.rows { display: grid; column-gap: 24px; }
.row { display: flex; height: calc(22px * var(--desertfox-font-scale, 1)); line-height: calc(22px * var(--desertfox-font-scale, 1)); white-space: nowrap; overflow: hidden; }
.divider { grid-column: 1 / -1; height: 1px; margin: calc(10px * var(--desertfox-font-scale, 1)) 0; }
.key-slot { display: flex; flex: none; min-width: var(--key-slot-width, 0); }
.key { min-width: var(--key-min-width, 3ch); }
.arrow { padding-right: 8px; }
.label { overflow: hidden; text-overflow: ellipsis; }
.footer { margin-top: 6px; padding-top: 6px; text-align: center; }
.repeat { margin-top: 4px; white-space: nowrap; }
.note { margin-top: 4px; }
.footer span { margin: 0 4px 0 14px; }`;
