export interface ComposeDetails {
    isPlainText?: boolean;
    body?: string;
    plainTextBody?: string;
}

const QUOTE_SELECTOR = "div.moz-cite-prefix, blockquote[type=cite]";
// A link starts at `https://` and runs to the next space or quote. Trailing sentence punctuation is cut off the end afterwards.
const BARE_URL = /(?<![\w/])https:\/\/[^\s<>"']+/g;
const URL_TAIL = /[.,;:!?\]}]+$/;

/** The address without the sentence punctuation that ends it. A closing parenthesis stays when the address holds the opening one, as in a wiki page title. */
function trim_tail(address: string): string {
    let trimmed = address;
    for (;;) {
        const next = trimmed.replace(URL_TAIL, "");
        const closes_outer = next.endsWith(")") && next.split(")").length > next.split("(").length;
        if (closes_outer) return trim_tail(next.slice(0, -1));
        if (next === trimmed) return trimmed;
        trimmed = next;
    }
}

/** Plain compose: the text goes first and the quote follows after a blank line. */
export function insert_into_plain(body: string, text: string): string {
    return `${text}\n\n${body.replace(/^\n+/, "")}`;
}

/** The pieces of one line: text, and each bare `https://` address that parses as a URL as a link. Built with DOM calls, so neither href nor text is ever read as markup. */
function line_nodes(document: Document, line: string): Node[] {
    const nodes: Node[] = [];
    let from = 0;
    for (const found of line.matchAll(BARE_URL)) {
        const address = trim_tail(found[0]);
        if (!URL.canParse(address)) continue;
        const start = found.index;
        if (start > from) nodes.push(document.createTextNode(line.slice(from, start)));
        const link = document.createElement("a");
        link.href = new URL(address).href;
        link.textContent = address;
        nodes.push(link);
        from = start + address.length;
    }
    if (from < line.length) nodes.push(document.createTextNode(line.slice(from)));
    return nodes;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const NO_LINKS_INSIDE = new Set(["a", "pre", "code"]);

const is_blank_text = (node: Node): boolean => node.nodeType === TEXT_NODE && (node.nodeValue ?? "").trim() === "";

/** Turns the bare `https://` addresses in the text nodes under `nodes` into links, except inside a link or code. Returns the nodes to use in place of `nodes`. */
function link_bare_urls(document: Document, nodes: Node[]): Node[] {
    return nodes.flatMap((node) => {
        if (node.nodeType === TEXT_NODE) return line_nodes(document, node.nodeValue ?? "");
        const element = node as Element;
        if (node.nodeType === ELEMENT_NODE && !NO_LINKS_INSIDE.has(element.localName)) element.replaceChildren(...link_bare_urls(document, Array.from(element.childNodes)));
        return [node];
    });
}

/** Thunderbird's cursor line as it opens it: a paragraph that holds only a break, or a bare break when the app writes no paragraphs. */
function is_empty_line(node: Node): boolean {
    if (node.nodeType !== ELEMENT_NODE) return false;
    const element = node as Element;
    if (element.localName === "br") return true;
    const inside = Array.from(element.childNodes).filter((child) => !is_blank_text(child));
    return element.localName === "p" && inside.length === 1 && (inside[0] as Element).localName === "br";
}

/**
 * The cursor line of a reply above the quote, which opens the body ahead of the signature and the quote. A reply below the quote opens with the quote and a message without one has no such line, so both answer `undefined`.
 * Only the first node counts, text nodes included: in `typed<br>` the break ends a line the user wrote.
 */
function cursor_line_above_quote(body: HTMLElement): ChildNode | undefined {
    if (!Array.from(body.children).some((child) => child.matches(QUOTE_SELECTOR))) return undefined;
    const first = Array.from(body.childNodes).find((node) => !is_blank_text(node));
    return first !== undefined && is_empty_line(first) ? first : undefined;
}

/**
 * HTML compose: one `div` per line, then an empty paragraph. In a reply above the quote they replace Thunderbird's cursor line, so the signature and the quote follow them. Otherwise they go before the first quote node, or at the top when there is no quote. Lines are set as text nodes or `textContent`, so the text is escaped when the document is written out and never read as markup. The empty paragraph is Thunderbird's own blank line, which survives `setComposeDetails` where an empty `div` does not.
 * `link_urls` turns bare `https://` addresses into links, still without any string HTML.
 * `markdown_nodes` replaces the per-line divs with nodes the caller built from an allowlist (`compose_markdown.ts`). They are DOM nodes and never a string, so the body is still never read as markup.
 */
export function insert_into_html(html: string, text: string, options: { link_urls?: boolean; markdown_nodes?: (target: Document) => Node[] } = {}): string {
    const document = new DOMParser().parseFromString(html, "text/html");
    const cursor_line = cursor_line_above_quote(document.body);
    const anchor = cursor_line ?? document.body.querySelector(QUOTE_SELECTOR) ?? document.body.firstChild;
    for (const block of [...text_nodes(document, text, options), blank_paragraph(document)]) document.body.insertBefore(block, anchor);
    cursor_line?.remove();
    return document.documentElement.outerHTML;
}

/** The nodes of `text`: one `div` per line, or the markdown nodes. Built with DOM calls, so nothing is read as markup. */
export function text_nodes(document: Document, text: string, options: { link_urls?: boolean; markdown_nodes?: (target: Document) => Node[] } = {}): Node[] {
    const built = options.markdown_nodes?.(document);
    if (built !== undefined) return options.link_urls ? link_bare_urls(document, built) : built;
    return text.split("\n").map((line) => {
        const block = document.createElement("div");
        if (line === "") block.append(document.createElement("br"));
        else if (options.link_urls) block.append(...line_nodes(document, line));
        else block.textContent = line;
        return block;
    });
}

/** Thunderbird's own blank line, which survives `setComposeDetails` where an empty `div` does not. */
export function blank_paragraph(document: Document): HTMLElement {
    const blank_line = document.createElement("p");
    blank_line.append(document.createElement("br"));
    return blank_line;
}

/** The details that put `text` above the quote of an open compose window, in the window's own format. */
export function details_with_text(details: ComposeDetails, text: string, options: { link_urls?: boolean; no_empty_tail?: boolean; markdown_nodes?: (target: Document) => Node[] } = {}): { plainTextBody: string } | { body: string } {
    const plain_body = details.plainTextBody ?? "";
    // `no_empty_tail` keeps a plain window with nothing after the text (no signature, no quote) at exactly the text, with no separator after it.
    if (details.isPlainText && options.no_empty_tail && plain_body.trim() === "") return { plainTextBody: text };
    return details.isPlainText ? { plainTextBody: insert_into_plain(plain_body, text) } : { body: insert_into_html(details.body ?? "", text, options) };
}
