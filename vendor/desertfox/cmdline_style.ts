// The command line page's structure sheet: layout, row sizes, clipping and the icon masks. Pure text, so another host can import it. The build puts it into cmdline.html at the marker.
// The look (colors, fonts, lines, the role defaults) is the ui style's `cmdline.css`, which the page links after this sheet.
export const CMDLINE_STYLE = `
      html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
      body { display: flex; flex-direction: column; justify-content: flex-end; }
      .desertfox-cmdline { box-sizing: border-box; flex: none; container-type: inline-size; }
      /* The place (ui_style_placement.ts) owns these rules, so a style's cmdline.css sets no layout here, only its edges per place on body[data-placement]. At the top and in the middle the line comes first and the list opens below it, best match next to the line. */
      body[data-placement="top"], body[data-placement="center"] { justify-content: flex-start; }
      body[data-placement="top"] .desertfox-cmdline, body[data-placement="center"] .desertfox-cmdline { display: flex; flex-direction: column-reverse; }
      /* Unseen until the host says it moved the frame, so the line never shows at the bottom first. Opacity, not visibility: a hidden input cannot take the focus. */
      body:is([data-placement="top"], [data-placement="center"]):not([data-placed]) .desertfox-cmdline { opacity: 0; }
      body[data-placement="top"][data-placed] .desertfox-cmdline { animation: desertfox-cmdline-slide 120ms ease-out; }
      @keyframes desertfox-cmdline-slide { from { transform: translateY(-100%); } }
      @media (prefers-reduced-motion: reduce) { body[data-placement="top"][data-placed] .desertfox-cmdline { animation: none; } }
      /* The keys panel of list mode: it never takes a click or the focus from the input. */
      #keys { pointer-events: none; user-select: none; }
      .desertfox-cmdline-note { padding: 0 .75rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      /* List mode: the keys act on rows and type nothing, so the caret goes. */
      .desertfox-cmdline-list .desertfox-cmdline-input { caret-color: transparent; }
      .desertfox-cmdline-row { display: flex; align-items: center; padding: .25rem .75rem; }
      /* The mode of the line, empty until vim mode is in use. The width fits each label but the longest, so the text keeps its place as the mode changes. */
      .desertfox-cmdline-vim { flex: none; min-width: 7ch; margin-right: .75rem; white-space: pre; user-select: none; }
      .desertfox-cmdline-vim:empty { display: none; }
      .desertfox-cmdline-prompt { white-space: pre; }
      .desertfox-cmdline-prompt-colon { margin-right: .5rem; }
      .desertfox-cmdline-input { flex: 1; background: transparent; color: inherit; border: 0; outline: 0; font: inherit; }
      /* Not focusable and not selectable, so a click or Tab never moves the caret out of the input. The input keeps the room: the area is capped by the address cut and hides on a narrow line. */
      .desertfox-cmdline-status { flex: none; display: flex; gap: 1ch; margin-left: .75rem; white-space: pre; user-select: none; }
      .desertfox-cmdline-status[hidden] { display: none; }
      /* Each row is 20px at the default scale, or the height a style sets in --desertfox-cmdline-row-height on .desertfox-cmdline. The keys column is last and never shrinks: --desertfox-keys-width is its widest text. */
      .desertfox-cmdline-list { overflow: hidden; }
      .desertfox-cmdline-item { display: flex; align-items: center; gap: .75rem; height: max(14px, calc(var(--desertfox-cmdline-row-height, 20px) * var(--desertfox-font-scale, 1))); padding: 0 .75rem; white-space: nowrap; }
      /* Tab rows lead with fixed-width cells, so the names line up. The flag icons are masks, so they take the text color. */
      .desertfox-cmdline-tab-status { flex: 0 0 calc(14px + var(--desertfox-flags-width, 0px)); display: flex; align-items: center; }
      /* The marker sits in the row's left padding, so selected and unselected rows keep their columns. */
      .desertfox-cmdline-item-selected { position: relative; }
      .desertfox-cmdline-item-selected::before { content: "+"; position: absolute; left: .25rem; }
      .desertfox-cmdline-tab-window { flex: 0 0 2ch; text-align: right; }
      .desertfox-cmdline-lead-num { flex: 0 0 2ch; text-align: right; }
      .desertfox-cmdline-flag { flex: 0 0 12px; height: 12px; margin-left: 2px; background: currentColor; mask: var(--desertfox-flag-mask) center / contain no-repeat; -webkit-mask: var(--desertfox-flag-mask) center / contain no-repeat; }
      .desertfox-cmdline-tab-mark:not(.desertfox-cmdline-flag) { flex: 0 0 12px; margin-left: 2px; }
      .desertfox-cmdline-item-here .desertfox-cmdline-name::before { content: ""; display: inline-block; width: 1.25ch; height: 1.25ch; margin-right: .75ch; vertical-align: -.1ch; mask: var(--desertfox-flag-mask) center / contain no-repeat; }
      .desertfox-cmdline-flag-current, .desertfox-cmdline-item-here { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M4 2l9 6-9 6z'/></svg>"); }
      .desertfox-cmdline-flag-last { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M13 3v5H4M7 4.5L3.5 8 7 11.5' fill='none' stroke='black' stroke-width='1.6'/></svg>"); }
      .desertfox-cmdline-flag-pinned { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M5 1h6v1.5l-1 1V7l2.5 2.5V11H8.8v4L8 16l-.8-1v-4H3.5V9.5L6 7V3.5l-1-1z'/></svg>"); }
      .desertfox-cmdline-flag-audible { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M1 6h3l4-3.5v11L4 10H1z'/><path d='M10.5 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6.5 6.5 0 0 1 0 9' fill='none' stroke='black' stroke-width='1.4'/></svg>"); }
      .desertfox-cmdline-flag-muted { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M1 6h3l4-3.5v11L4 10H1z'/><path d='M10.5 6l4 4M14.5 6l-4 4' fill='none' stroke='black' stroke-width='1.4'/></svg>"); }
      .desertfox-cmdline-flag-split { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><rect x='1.5' y='2.5' width='13' height='11' rx='1.5' fill='none' stroke='black' stroke-width='1.5'/><path d='M8 2.5v11' stroke='black' stroke-width='1.5'/></svg>"); }
      .desertfox-cmdline-flag-discarded { --desertfox-flag-mask: url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='6.3' fill='none' stroke='black' stroke-width='1.5'/><path d='M4.8 8h6.4' stroke='black' stroke-width='1.5'/></svg>"); }
      .desertfox-cmdline-container, .desertfox-cmdline-favicon { position: relative; flex: 0 0 14px; height: 14px; }
      .desertfox-cmdline-container img, .desertfox-cmdline-favicon img { position: absolute; inset: 0; width: 14px; height: 14px; }
      .desertfox-cmdline-container:has(img) { background: var(--desertfox-container-color); mask: var(--desertfox-container-icon) center / contain no-repeat; -webkit-mask: var(--desertfox-container-icon) center / contain no-repeat; }
      .desertfox-cmdline-container img { opacity: 0; }
      .desertfox-cmdline-container.desertfox-cmdline-container-dot { mask: none; -webkit-mask: none; background: none; }
      .desertfox-cmdline-container-dot::before { content: ""; position: absolute; inset: 3px; border-radius: 50%; background: var(--desertfox-container-color); }
      .desertfox-cmdline-favicon::before { content: ""; position: absolute; inset: 2px; box-sizing: border-box; }
      .desertfox-cmdline-favicon:has(img:not([hidden]))::before { display: none; }
      .desertfox-cmdline-name { flex: 0 1 var(--desertfox-name-width); box-sizing: border-box; min-width: min(var(--desertfox-name-width), 9ch); max-width: var(--desertfox-name-share, 60%); overflow: hidden; text-overflow: ellipsis; }
      .desertfox-cmdline-link:hover { cursor: pointer; }
      /* The description takes the space that is left, down to a quarter of the row. */
      .desertfox-cmdline-description { flex: 1 1 0; min-width: 25%; overflow: hidden; text-overflow: ellipsis; }
      .desertfox-cmdline-args { flex: 0 1 auto; max-width: 45%; overflow: hidden; text-overflow: ellipsis; }
      .desertfox-cmdline-tag { flex: 0 0 auto; }
      .desertfox-cmdline-args-short { display: none; }
      .desertfox-cmdline-keys { flex: 0 0 var(--desertfox-keys-width); text-align: right; }
      @container (max-width: 30rem) {
        .desertfox-cmdline-status { display: none; }
      }
      @container (max-width: 40rem) {
        .desertfox-cmdline-args-full { display: none; }
        .desertfox-cmdline-args-short { display: inline; }
      }
`;
