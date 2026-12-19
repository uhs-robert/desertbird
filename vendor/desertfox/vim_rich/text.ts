// The text of one editing host as the flat string the vim engine reads, with a map from a character boundary to a DOM point and back. Each block is one line, a `<br>` inside a block ends a line, and an atomic inline (an image, a mention chip, a `contenteditable=false` island) is one placeholder character.
// `caret/text_model.ts` is the model of the page's rendered text. It drops editable text and merges empty lines, which an edit cannot do, so this walk keeps its own rules.

// The window of the host document. `Window` alone lacks the constructors (`MutationObserver`, `KeyboardEvent`), which `typeof globalThis` adds.
export type RichWindow = Window & typeof globalThis;

// `block` is the block whose line the point is in.
export type DomPoint = { node: Node; offset: number; block?: Element | undefined };

export type RichText = {
  text: string;
  // The DOM point of the boundary before character `index`, or after the last character of a line: the points `Selection` takes for a caret or a range end. Undefined where no DOM point stands for it.
  edge_at_: (index: number) => DomPoint | undefined;
  // The boundary index of a DOM point of the host. Undefined for a point outside it, or for none.
  index_of_: (node: Node | null | undefined, offset: number) => number | undefined;
};

export const ATOMIC_PLACEHOLDER = "￼";

// A text without the placeholders, which stand for items that typing cannot make. In a block each one leaves a space, so the columns stay aligned.
export const writable_text = (text: string, in_block?: boolean): string => text.replaceAll(ATOMIC_PLACEHOLDER, in_block ? " " : "");

// A run is a text node's kept characters, or one atomic inline. `offsets_` gives each kept character's offset in the node, and is missing on an atomic and on an empty line, which holds no characters: its run has `length_` 0 and stands at the `<br>`.
// `nth_` is the node's place in its parent, kept because a search for it would scan all the siblings for each run a lookup passes.
type Run = { from_: number; length_: number; node_: Node; nth_: number; block_: Element; offsets_?: number[] | undefined };

const ATOMIC_TAGS = /^(img|svg|canvas|video|audio|iframe|input|textarea|select|button|object|embed)$/;
// A blank that the page collapses. A no-break space is a character of its own.
const COLLAPSIBLE = /[ \t\n\r\f]/;

// Blanks and line feeds stay in `pre*` and in `break-spaces`, which ProseMirror's own sheet sets.
const keeps_blanks = (style: CSSStyleDeclaration): boolean => /^(pre|break)/.test(style.whiteSpace);

// The point before character `at` of a run, or after it.
const point_of = ({ node_, nth_, offsets_, block_ }: Run, at: number, after = 0): DomPoint => ({ node: offsets_ ? node_ : node_.parentNode!, offset: (offsets_ ? offsets_[at]! : nth_) + after, block: block_ });

export function build_rich_text(win: RichWindow, host: HTMLElement): RichText {
  const runs: Run[] = [];
  let text = "";
  let last_block: Element | undefined;
  let after_space = true;

  // The text ends in a line break and no line stands after it. The page draws no line there, so the caret has no place in it.
  const at_bare_break = (): boolean => text.endsWith("\n") && runs.at(-1)!.from_ !== text.length;

  // The page does not draw the last blank of a block, such as a line break of the HTML source, and Firefox tears the last word when Enter comes after it. So it is no part of the line. A blank before a `<br>` stays, as in the "-- " of a signature: Enter before it would take it to the next row.
  const trim_line = (): void => {
    if (!after_space || !text.endsWith(" ")) return;
    text = text.slice(0, -1);
    const run = runs.at(-1)!;
    run.offsets_!.pop();
    if (!--run.length_) runs.pop();
  };

  // A block that has not begun a line begins one, after the "\n" that ends the one before. A `<br>` or a line feed right before the block is that "\n".
  const open_line = (block: Element): void => {
    if (block === last_block) return;
    trim_line();
    if (last_block && !at_bare_break()) text += "\n";
    last_block = block;
    after_space = true;
  };

  const add_run = (node_: Node, nth_: number, block_: Element, kept: string, offsets_?: number[]): void => {
    runs.push({ from_: text.length, length_: kept.length, node_, nth_, block_, offsets_ });
    text += kept;
  };

  const add_text = (node: Text, block: Element, pre: boolean, nth: number): void => {
    const offsets: number[] = [];
    let piece = "";
    let blank_before = after_space || block !== last_block;
    const data = node.data;
    for (let offset = 0; offset < data.length; offset++) {
      const char = data[offset]!;
      const blank = !pre && COLLAPSIBLE.test(char);
      if (blank && blank_before) continue;
      piece += blank || char === "\u00a0" ? " " : char;
      offsets.push(offset);
      blank_before = blank;
    }
    if (!piece) return;
    open_line(block);
    add_run(node, nth, block, piece, offsets);
    after_space = blank_before;
  };

  const add_break = (br: Element, block: Element, nth: number): void => {
    open_line(block);
    // An empty line has no character to point at, so a break is its point: the placeholder break of an empty block, or the break that ends the line.
    if (!text || text.endsWith("\n")) add_run(br, nth, block, "");
    text += "\n";
    after_space = true;
  };

  const visit = (node: Node, block: Element, pre: boolean, nth: number): void => {
    if (node.nodeType === 3) return add_text(node as Text, block, pre, nth);
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    const style = win.getComputedStyle(element);
    if (style.display === "none") return;
    // The marker that Quill puts in each list item.
    if (element.className === "ql-ui") return;
    if (tag === "br") return add_break(element, block, nth);
    if (ATOMIC_TAGS.test(tag) || (element as HTMLElement).isContentEditable === false) {
      open_line(block);
      add_run(element, nth, block, ATOMIC_PLACEHOLDER);
      after_space = false;
      return;
    }
    const inner_block = /^(inline|contents)/.test(style.display) ? block : element;
    const inner_pre = keeps_blanks(style);
    element.childNodes.forEach((child, at) => visit(child, inner_block, inner_pre, at));
  };

  visit(host, host, false, 0);
  trim_line();
  // A `<br>` last in the host only gives its line a height. A line feed of preformatted text there is a character, and the caret can stand after it.
  const last_run = runs.at(-1);
  if (at_bare_break() && last_run!.from_ + last_run!.length_ < text.length) text = text.slice(0, -1);

  // The first run that `reaches` a place. The runs are in the order of the text, so halving finds it: an edit over many rows asks for each of them, and a caret on an empty row several times for each key.
  const first_run = (reaches: (run: Run) => boolean): Run | undefined => {
    let low = 0;
    let high = runs.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (reaches(runs[middle]!)) high = middle;
      else low = middle + 1;
    }
    return runs[low];
  };

  // The run that holds character `index`, or the empty line there. Undefined at a "\n" the walk added between runs.
  const run_with = (index: number): Run | undefined => {
    const run = first_run(({ from_, length_ }) => index < from_ + (length_ || 1));
    return run && run.from_ <= index ? run : undefined;
  };

  const edge_at_ = (index: number): DomPoint | undefined => {
    const before = text[index - 1] !== "\n" && run_with(index - 1);
    if (before && before.length_) return point_of(before, index - 1 - before.from_, 1);
    // The empty line between two "\n" of preformatted text has no node of its own: the point is before the "\n" that ends it.
    const run = run_with(index);
    if (run) return point_of(run, index - run.from_);
    if (index !== text.length) return undefined;
    // The end of text that ends in a "\n" has no run of its own: it is the end of the last one.
    return last_run ? point_of(last_run, last_run.length_ - 1, 1) : { node: host, offset: 0 };
  };

  // A DOM point between nodes stands before the first run at or after it. At the end of a block that is the next line's start, which belongs one character earlier, at the end of this line.
  const index_at_element = (node: Node, offset: number): number => {
    const range = win.document.createRange();
    range.setStart(node, offset);
    const run = first_run((candidate) => {
      const point = point_of(candidate, 0);
      return range.comparePoint(point.node, point.offset) >= 0;
    });
    if (!run) return text.length;
    return text[run.from_ - 1] === "\n" && !node.contains(run.node_) ? run.from_ - 1 : run.from_;
  };

  return {
    text,
    edge_at_,
    index_of_: (node, offset) => {
      // `contains` is false for no node.
      if (!host.contains(node!)) return undefined;
      const run = runs.find((candidate) => candidate.offsets_ && candidate.node_ === node);
      return run ? run.from_ + run.offsets_!.filter((raw) => raw < offset).length : index_at_element(node!, offset);
    },
  };
}
