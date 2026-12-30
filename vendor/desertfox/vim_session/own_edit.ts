// True only while the mode's own edit runs, so the block on typed characters lets that edit through.
let own_edit = false;

export const is_own_edit = (): boolean => own_edit;

// Runs one edit of the mode, or several with some in calls of their own. The flag goes back even when the edit throws: a stuck flag would turn the block off for the rest of the page.
export function as_own_edit<Result>(edit: () => Result): Result {
  const was_on = own_edit;
  own_edit = true;
  try {
    return edit();
  } finally {
    own_edit = was_on;
  }
}
