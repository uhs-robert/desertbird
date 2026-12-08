// The one-time intro of the pages: each look's `ui_styles/<look>/pages.css` animates the marked boxes in its own way (Reticle pulls brackets in from the box edges while the content fades up).
// The pages call it after their first draw. Later draws build new boxes, so nothing replays. A change of look calls `remark_lock_on`, and the new look's keyframe names restart the animation.
// The redraws that a look switch causes carry that one intro on: their fresh boxes join it at the point it has reached, so it never starts over.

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
  mark_boxes(root, box_selector);
}

// How long after a look switch a redraw still replays. A switch also rewrites the config status and then the files config, so the page redraws once or twice, and each redraw swaps in unmarked boxes after the switch already marked the old ones.
const REPLAY_WINDOW_MS = 1500;
let switched_at = -Infinity;

// Marks the boxes in view again after a look switch. A box that stays marked restarts through the new look's keyframe name, so the unmark and mark here take effect in one style pass and only refresh the delays. Before the first draw it does nothing, so the first intro is not spent on an empty page.
export function remark_lock_on(root: ParentNode, box_selector: string): void {
  if (!played) return;
  switched_at = Date.now();
  mark_again(root, box_selector);
}

function mark_again(root: ParentNode, box_selector: string): void {
  for (const box of Array.from(root.querySelectorAll("[data-lock-on]"))) {
    box.removeAttribute("data-lock-on");
    (box as HTMLElement).style.removeProperty("--lock-on-delay");
  }
  mark_boxes(root, box_selector);
}

// Called after every redraw but the first: marks the new boxes when a look switch came just before the redraw started or during it. The redraw's start time counts, so slow list reads do not use up the window.
// The new boxes then skip ahead to where the switch's intro is now. Marked alone they start from the first frame, and a switch redraws twice, so the intro would restart about 100 ms in and stutter.
export function remark_after_redraw(root: ParentNode, box_selector: string, redraw_started_at: number): void {
  if (redraw_started_at - switched_at > REPLAY_WINDOW_MS) return;
  mark_again(root, box_selector);
  const intro_at_ms = Date.now() - switched_at;
  // `subtree` reaches the children and pseudo-elements that animate with a box, and the hint, whose fixed delay ignores --lock-on-delay.
  for (const box of Array.from(root.querySelectorAll("[data-lock-on]"))) {
    for (const animation of box.getAnimations({ subtree: true })) animation.currentTime = intro_at_ms;
  }
}

function mark_boxes(root: ParentNode, box_selector: string): void {
  const boxes = Array.from(root.querySelectorAll(box_selector)).filter((box) => !box.parentElement?.closest(box_selector) && in_view(box));
  boxes.forEach((box, at) => {
    (box as HTMLElement).style.setProperty("--lock-on-delay", `${Math.min(at * STEP_MS, MAX_DELAY_MS)}ms`);
    box.setAttribute("data-lock-on", "");
  });
}
