// The one-time reveal of the Reticle look: brackets pull in from the box edges while the content fades up. The page calls it after its first draw.
// Later draws build new boxes, so nothing replays. `ui_styles/reticle/pages.css` animates only the marked boxes.

const STEP_MS = 55;
const MAX_DELAY_MS = 440;

let played = false;

const in_view = (box: Element): boolean => {
  const { top, bottom } = box.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight;
};

// Marks each outermost box in view and starts them in turn down the page. A box inside another rides along with it, and a box below the fold has nothing to reveal.
export function mark_lock_on_once(root: ParentNode, box_selector: string): void {
  if (played) return;
  played = true;
  const boxes = Array.from(root.querySelectorAll(box_selector)).filter((box) => !box.parentElement?.closest(box_selector) && in_view(box));
  boxes.forEach((box, at) => {
    (box as HTMLElement).style.setProperty("--lock-on-delay", `${Math.min(at * STEP_MS, MAX_DELAY_MS)}ms`);
    box.setAttribute("data-lock-on", "");
  });
}
