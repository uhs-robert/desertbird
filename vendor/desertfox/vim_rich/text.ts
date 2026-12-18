// The text of one editing host as the flat string the vim engine reads, with a map from a character boundary to a DOM point and back. Each block is one line, a `<br>` inside a block ends a line, and an atomic inline (an image, a mention chip, a `contenteditable=false` island) is one placeholder character.
// `caret/text_model.ts` is the model of the page's rendered text. It drops editable text and merges empty lines, which an edit cannot do, so this walk keeps its own rules.

// The window of the host document. `Window` alone lacks the constructors (`MutationObserver`, `KeyboardEvent`), which `typeof globalThis` adds.
export type RichWindow = Window & typeof globalThis;

export type DomPoint = { node: Node; offset: number };

export type RichText = {
  text: string;
  // The DOM point of the boundary before character `index`, or after the last character of a line: the points `Selection` takes for a caret or a range end. Undefined where no DOM point stands for it.
  edge_at_: (index: number) => DomPoint | undefined;
  // The boundary index of a DOM point of the host. Undefined for a point outside it.
  index_of_: (node: Node, offset: number) => number | undefined;
};

export const ATOMIC_PLACEHOLDER = "￼";

// A run is a text node's kept characters, or one atomic inline. `offsets` gives each kept character's offset in the node, and is missing on an atomic. An empty line holds no characters: its run has `length` 0 and stands at the `<br>` or the empty block.
type Run = { from: number; length: number; node: Node; offsets?: number[]; point: DomPoint };

const SKIPPED = new Set(["script", "style", "template", "noscript", "head"]);
const ATOMIC_TAGS = new Set(["img", "svg", "canvas", "video", "audio", "iframe", "input", "textarea", "select", "button", "object", "embed"]);
// A blank that the page collapses. A no-break space is a character of its own.
const COLLAPSIBLE = /[ \t\n\r\f]/;

// Blanks and line feeds stay in `pre*` and in `break-spaces`, which ProseMirror's own sheet sets.
const keeps_blanks = (style: CSSStyleDeclaration): boolean => /^(pre|break)/.test(style.whiteSpace);

const child_index = (node: Node): number => Array.prototype.indexOf.call(node.parentNode!.childNodes, node);

// The `<br>` closes the line it sits on only when text or another break follows it in its block. Last in its block it is the placeholder that gives an empty block its height.
function is_trailing(win: RichWindow, br: Node, block: Element): boolean {
  for (let node: Node | null = br; node && node !== block; node = node.parentNode) {
    for (let next = node.nextSibling; next; next = next.nextSibling) if (next.nodeType === 1 ? win.getComputedStyle(next as Element).display !== "none" : (next as Text).data?.length) return false;
  }
  return true;
}

export function build_rich_text(win: RichWindow, host: HTMLElement): RichText {
  const runs: Run[] = [];
  const by_text = new Map<Node, Run>();
  let text = "";
  let last_block: Element | undefined;
  let started = false;
  let after_space = true;

  // A block that has not begun a line begins one, after the "\n" that ends the one before.
  const open_line = (block: Element): void => {
    if (block === last_block) return;
    if (started) text += "\n";
    started = true;
    last_block = block;
    after_space = true;
  };

  const add_text = (node: Text, block: Element, pre: boolean): void => {
    const offsets: number[] = [];
    let piece = "";
    let blank_before = after_space || block !== last_block;
    const data = node.data;
    for (let offset = 0; offset < data.length; offset++) {
      const char = data[offset]!;
      const blank = !pre && COLLAPSIBLE.test(char);
      if (blank && blank_before) continue;
      piece += blank ? " " : char === "\u00a0" ? " " : char;
      offsets.push(offset);
      blank_before = blank;
    }
    if (piece === "") return;
    open_line(block);
    const run = { from: text.length, length: piece.length, node, offsets, point: { node, offset: offsets[0]! } };
    runs.push(run);
    by_text.set(node, run);
    text += piece;
    after_space = blank_before;
  };

  const add_break = (br: Element, block: Element): void => {
    open_line(block);
    const trailing = is_trailing(win, br, block);
    // An empty line has no character to point at, so a break is its point: the placeholder break of an empty block, or the break that ends the line.
    if (text === "" || text.endsWith("\n")) runs.push({ from: text.length, length: 0, node: br, point: { node: br.parentNode!, offset: child_index(br) } });
    if (trailing) return;
    text += "\n";
    after_space = true;
  };

  const visit = (node: Node, block: Element, pre: boolean): void => {
    if (node.nodeType === 3) return add_text(node as Text, block, pre);
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (SKIPPED.has(tag)) return;
    const style = win.getComputedStyle(element);
    if (style.display === "none") return;
    if (tag === "br") return add_break(element, block);
    if (ATOMIC_TAGS.has(tag) || (element as HTMLElement).isContentEditable === false) {
      open_line(block);
      runs.push({ from: text.length, length: 1, node: element, point: { node: element.parentNode!, offset: child_index(element) } });
      text += ATOMIC_PLACEHOLDER;
      after_space = false;
      return;
    }
    const inner_block = style.display.startsWith("inline") || style.display === "contents" ? block : element;
    const inner_pre = keeps_blanks(style);
    for (const child of Array.from(element.childNodes)) visit(child, inner_block, inner_pre);
  };

  const host_style = win.getComputedStyle(host);
  for (const child of Array.from(host.childNodes)) visit(child, host, keeps_blanks(host_style));

  // The run that holds character `index`, or undefined at a "\n" the walk added between runs.
  const run_with = (index: number): Run | undefined => {
    let low = 0;
    let high = runs.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (runs[middle]!.from <= index) low = middle;
      else high = middle - 1;
    }
    const run = runs[low];
    return run && run.from <= index && index < run.from + run.length ? run : undefined;
  };

  const point_after = (run: Run, at: number): DomPoint => (run.offsets ? { node: run.node, offset: run.offsets[at]! + 1 } : { node: run.node.parentNode!, offset: child_index(run.node) + 1 });
  const point_before = (run: Run, at: number): DomPoint => (run.offsets ? { node: run.node, offset: run.offsets[at]! } : run.point);

  const edge_at_ = (index: number): DomPoint | undefined => {
    if (index > 0 && text[index - 1] !== "\n") {
      const run = run_with(index - 1);
      if (run) return point_after(run, index - 1 - run.from);
    } else if (index < text.length && text[index] !== "\n") {
      const run = run_with(index);
      if (run) return point_before(run, index - run.from);
    }
    const empty = runs.find((run) => run.length === 0 && run.from === index);
    if (empty) return empty.point;
    // The empty line between two "\n" of preformatted text has no node of its own: the point is before the "\n" that ends it.
    const inside = run_with(index);
    if (inside) return point_before(inside, index - inside.from);
    // The end of text that ends in a "\n" has no run of its own: it is the end of the last one.
    const last = runs.findLast((run) => run.length > 0);
    return text === "" ? { node: host, offset: 0 } : last && index === text.length ? point_after(last, last.length - 1) : undefined;
  };

  // A DOM point between nodes stands before the first run at or after it. At the end of a block that is the next line's start, which belongs one character earlier, at the end of this line.
  const index_at_element = (node: Node, offset: number): number => {
    const range = win.document.createRange();
    range.setStart(node, offset);
    const run = runs.find((candidate) => range.comparePoint(candidate.point.node, candidate.point.offset) >= 0);
    if (!run) return text.length;
    return run.from > 0 && text[run.from - 1] === "\n" && !node.contains(run.node) ? run.from - 1 : run.from;
  };

  return {
    text,
    edge_at_,
    index_of_: (node, offset) => {
      if (node !== host && !host.contains(node)) return undefined;
      const run = by_text.get(node);
      if (run) {
        const at = run.offsets!.findIndex((raw) => raw >= offset);
        return run.from + (at < 0 ? run.offsets!.length : at);
      }
      return index_at_element(node, offset);
    },
  };
}
