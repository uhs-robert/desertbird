// The links and pictures of a message that its plain text does not show. The HTML is hostile: it is only parsed into a document that has no window, which loads nothing and runs nothing, and nothing here may insert it anywhere or follow an address.

import { body_texts } from "../handlers/clipboard.ts";
import type { MessagePart } from "../handlers/clipboard.ts";
import { safe_filename } from "../safe_filename.ts";
import { MAX_FIELD_CHARS, clean_line, cut_to_chars } from "./reads.ts";

export type ParseHtml = (html: string) => Document;

export const MAX_DOCUMENT_LINKS = 50;
export const MAX_OTHER_LINKS = 50;
export const MAX_ADDRESS_CHARS = 4096;
// The longest name DNS can hold. No link with a longer host leads anywhere, and cutting one would hide its end, the part that says whose it is.
const MAX_HOST_NAME_CHARS = 253;

// The file types a download can recognize by their first bytes. A csv file has no such mark, so a link to one counts as `other`.
const DOCUMENT_NAME = /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|rtf)$/i;

export interface DocumentLink {
    kind: "document";
    text: string;
    host: string;
    /** The address as the message has it, a redirect never unwrapped. Missing when it is too long, since a cut address leads elsewhere. */
    url?: string;
    matched_by: "text" | "address";
    /** The label or the part of the address that names a document, as the sender wrote it, so it ends in a document extension. Uncut and unsafe: only `document_file_name` may turn it into a name that leaves. */
    named_as: string;
    /** Whether a download could save it: https, a whole address and no user name or password in it. */
    downloadable: boolean;
}

export interface OtherLink {
    kind: "other";
    text: string;
    host: string;
}

export type MessageLink = DocumentLink | OtherLink;

export interface PictureCounts {
    /** Every picture on a web server, the tiny ones too. */
    remote: number;
    /** The remote pictures declared at most 2 pixels wide or high, which are mostly trackers. */
    remote_tiny: number;
    data: number;
    embedded: number;
}

export interface MessageContents {
    /** In the order of the message, one for each address, within the limits. */
    links: MessageLink[];
    links_truncated: boolean;
    /** Counts the documents over the limit too. */
    document_count: number;
    pictures: PictureCounts;
    /** The Content-IDs of the parts that the HTML shows as pictures. */
    shown_content_ids: Set<string>;
}

/** Without the invisible characters, each run of white space and controls as one space. A sender's template can leave a zero-width mark after a file name, which would hide its extension. */
const one_line = (text: string): string => text.replace(/\p{Cf}+/gu, "").replace(/[\s\p{Cc}]+/gu, " ").trim();

function decoded(text: string): string {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}

/** The web address in `raw`, or undefined for a relative one and every other scheme. It takes the raw attribute, because the `href` property of a parsed link resolves against the add-on's own page or a `<base>` of the mail. */
function web_address(raw: string | null | undefined): URL | undefined {
    try {
        const url = new URL(raw ?? "");
        return /^https?:$/.test(url.protocol) && url.hostname.length <= MAX_HOST_NAME_CHARS ? url : undefined;
    } catch {
        return undefined;
    }
}

const last_segment = (path: string): string => path.split("/").at(-1) ?? "";

function document_name_in_path(url: URL): string | undefined {
    const name = decoded(last_segment(url.pathname)).trim();
    return DOCUMENT_NAME.test(name) ? name : undefined;
}

/** The document the address names, if any. Looks into the query too, where a redirect carries the address or the file name it leads to. */
function document_name_in_address(url: URL): string | undefined {
    const in_path = document_name_in_path(url);
    if (in_path !== undefined) return in_path;
    for (const value of url.searchParams.values()) {
        const nested = web_address(value);
        const in_nested_path = nested && document_name_in_path(nested);
        if (in_nested_path !== undefined) return in_nested_path;
        if (DOCUMENT_NAME.test(value.trim())) return last_segment(value.trim());
    }
    return undefined;
}

/** A safe file name for the link that always ends in a document extension, which tells a download what file to expect. */
export function document_file_name({ named_as }: DocumentLink): string {
    const extension = DOCUMENT_NAME.exec(named_as)?.[0] ?? "";
    // `safe_filename` takes quadratic time on a long run of dots.
    const stem = cut_to_chars(named_as.slice(0, named_as.length - extension.length), MAX_FIELD_CHARS).text;
    const name = safe_filename(`${stem}${extension}`, "document");
    // Of a name that is only an extension, such as `.pdf`, no more than `pdf` is left.
    return DOCUMENT_NAME.test(name) ? name : `document${extension}`;
}

/** `labels` holds what the message calls the link, cleaned, the visible text first. The one that names a document is reported, since it says which document. */
function classified(url: URL, labels: string[]): MessageLink {
    const document_label = labels.find((label) => DOCUMENT_NAME.test(label));
    const text = clean_line(document_label ?? labels.find((label) => label !== ""));
    const named_as = document_label ?? document_name_in_address(url);
    if (named_as === undefined) return { kind: "other", text, host: url.host };
    const is_whole = url.href.length <= MAX_ADDRESS_CHARS;
    const downloadable = is_whole && url.protocol === "https:" && url.username === "" && url.password === "";
    return { kind: "document", text, host: url.host, ...(is_whole && { url: url.href }), matched_by: document_label === undefined ? "address" : "text", named_as, downloadable };
}

/** How much a link says. Of two links with one address, such as a preview picture and the file name below it, the one that says more is kept. */
const detail_of = (link: MessageLink): number => (link.kind === "other" ? 0 : link.matched_by === "address" ? 2 : 4) + (link.text === "" ? 0 : 1);

/** One link per address, at the place of its first use. */
function create_link_list() {
    const by_address = new Map<string, MessageLink>();
    return {
        add(url: URL, labels: string[]): void {
            const link = classified(url, labels);
            const known = by_address.get(url.href);
            if (known === undefined || detail_of(link) > detail_of(known)) by_address.set(url.href, link);
        },
        within_limits(): Pick<MessageContents, "links" | "links_truncated" | "document_count"> {
            const all = [...by_address.values()];
            const seen = { document: 0, other: 0 };
            const links = all.filter((link) => ++seen[link.kind] <= (link.kind === "document" ? MAX_DOCUMENT_LINKS : MAX_OTHER_LINKS));
            return { links, links_truncated: links.length < all.length, document_count: seen.document };
        },
    };
}

// The parser takes quadratic time on tags that stay open and on the attributes of one element. At these limits the slowest of about 40 hostile inputs took 3.2 s in headless Firefox, and the host waits 10 s. That is a measurement, not a proof.
const MAX_TAGS = 40_000;
const MAX_GAPS = 100_000;

/** Throws when the HTML could hold the parser too long. It counts characters and trusts no structure, so a tag or attribute can be counted twice but never missed. */
function check_parse_cost(html_parts: string[]): void {
    let tags = 0;
    let gaps = 0;
    for (const html of html_parts) {
        for (const _tag of html.matchAll(/</g)) if (++tags > MAX_TAGS) throw new Error("the HTML has too many tags to scan");
        // Every attribute follows white space, a slash or the end of a quoted value.
        for (const _gap of html.matchAll(/[\s/]+|["']/g)) if (++gaps > MAX_GAPS) throw new Error("the HTML has too many attributes or words to scan");
    }
}

// The tags the parser calls formatting. While one is open it is copied, attributes and all, into every later paragraph, so the cost is their attributes times the paragraphs.
const FORMATTING_TAG = /<(\/?)(?=(?:a|b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)[\s/>])/gi;

/**
 * Parses with every formatting tag, `a` included, turned into a `wbr`, which the parser never holds open. The tag name becomes an attribute behind a random mark, and the tag's own attributes follow it: `<a href=x>` is `<wbr MARK-start-a href=x>`, and `</a>` is `<wbr MARK-end-a>`.
 * The same letters can stand in an attribute or a text, and `original` puts them back there.
 */
function parse_unformatted(html: string, parse_html: ParseHtml) {
    const mark = `x${globalThis.crypto.randomUUID()}`;
    const start = `${mark}-start-`;
    const end = `${mark}-end-`;
    return {
        parsed: parse_html(html.replace(FORMATTING_TAG, (_tag, slash: string) => `<wbr ${slash === "" ? start : end}`)),
        original: (text: string | null): string => (text ?? "").replaceAll(`<wbr ${start}`, "<").replaceAll(`<wbr ${end}`, "</"),
        /** Whether the element stands where a formatting tag, `a` included, was. */
        is_marker: (element: Element): boolean => element.localName === "wbr" && Array.from(element.attributes).some(({ name }) => name.startsWith(mark)),
        starts_link: (element: Element): boolean => element.hasAttribute(`${start}a`),
        ends_link: (element: Element): boolean => element.hasAttribute(`${end}a`),
    };
}

interface FoundLink {
    url: URL;
    text: string[];
    alts: string[];
    title: string;
    download: string;
}

interface FoundPicture {
    source: string;
    is_tiny: boolean;
}

/** Walks the document once. A link runs from its start to its end, to the next link, or to the end of the table cell it started in. */
function find_links_and_pictures(html: string, parse_html: ParseHtml): { links: FoundLink[]; pictures: FoundPicture[] } {
    const { parsed, original, starts_link, ends_link } = parse_unformatted(html, parse_html);
    const attribute = (element: Element, name: string): string => original(element.getAttribute(name));
    const links: FoundLink[] = [];
    const pictures: FoundPicture[] = [];
    let open: { link: FoundLink; start: Element } | undefined;

    const add_link = (element: Element): FoundLink | undefined => {
        const url = web_address(attribute(element, "href"));
        if (url === undefined) return undefined;
        const link = { url, text: [], alts: [], title: attribute(element, "title"), download: attribute(element, "download") };
        links.push(link);
        return link;
    };
    const enter = (node: Node): void => {
        if (node.nodeType === node.TEXT_NODE || node.nodeType === node.CDATA_SECTION_NODE) return void open?.link.text.push(original(node.nodeValue));
        if (node.nodeType !== node.ELEMENT_NODE) return;
        const element = node as Element;
        if (element.localName === "img") {
            pictures.push({ source: picture_source(element, attribute), is_tiny: is_tiny(element) });
            open?.link.alts.push(attribute(element, "alt"));
        } else if (element.localName === "area") add_link(element);
        else if (element.localName === "wbr" && starts_link(element)) {
            const link = add_link(element);
            open = link && { link, start: element };
        } else if (element.localName === "wbr" && ends_link(element)) open = undefined;
    };
    const leave = (node: Node): void => {
        if (open !== undefined && /^t[dh]$/i.test(node.nodeName) && node.contains(open.start)) open = undefined;
    };

    let node: Node | null = parsed.documentElement;
    while (node !== null) {
        enter(node);
        let next: Node | null = node.firstChild;
        while (next === null && node !== null) {
            leave(node);
            next = node.nextSibling;
            if (next === null) node = node.parentNode;
        }
        node = next;
    }
    return { links, pictures };
}

const MAX_TINY_PIXELS = 2;
const PIXELS_ATTRIBUTE = /^(\d+(?:\.\d+)?)(?:px)?$/i;
const PIXELS_STYLE = /(?:^|;)\s*(?:width|height)\s*:\s*(\d+(?:\.\d+)?)(?:px)?\s*(?=!|;|$)/gi;
function is_tiny(picture: Element): boolean {
    const attributes = ["width", "height"].map((side) => PIXELS_ATTRIBUTE.exec((picture.getAttribute(side) ?? "").trim())?.[1]);
    const styles = [...(picture.getAttribute("style") ?? "").matchAll(PIXELS_STYLE)].map((match) => match[1]);
    return [...attributes, ...styles].some((pixels) => pixels !== undefined && Number(pixels) <= MAX_TINY_PIXELS);
}

/** The first address of a `srcset` stands in for a missing `src`. */
const picture_source = (picture: Element, attribute: (element: Element, name: string) => string): string => (picture.hasAttribute("src") ? attribute(picture, "src") : (attribute(picture, "srcset").trim().split(/[\s,]/)[0] ?? "")).trim();

const PLAIN_ADDRESS = /https?:\/\/[^\s<>"]+/gi;

const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Trailing punctuation belongs to the sentence around the address, and so does a closing bracket that nothing in the address opens. A `/[...]+$/` in its place takes quadratic time on a long run of dots. */
function without_sentence_end(address: string): string {
    const count = new Map<string, number>();
    for (const char of address) if ("()[]{}".includes(char)) count.set(char, (count.get(char) ?? 0) + 1);
    let end = address.length;
    for (; end > 0; end--) {
        const last = address.charAt(end - 1);
        const opener = CLOSERS[last];
        if (opener !== undefined) {
            const closed = count.get(last) ?? 0;
            if (closed <= (count.get(opener) ?? 0)) break;
            count.set(last, closed - 1);
        } else if (!".,;:!?'".includes(last)) break;
    }
    return address.slice(0, end);
}

/** Reads every HTML part, also when the message has a plain part that `plain_body` prefers. A message with no HTML has the addresses in its plain text instead. Throws when the HTML is too much to scan. */
export function scan_message(root: MessagePart, parse_html: ParseHtml): MessageContents {
    const list = create_link_list();
    const pictures: PictureCounts = { remote: 0, remote_tiny: 0, data: 0, embedded: 0 };
    const shown_content_ids = new Set<string>();
    const html_parts = body_texts(root, "text/html").filter((html) => html.trim() !== "");
    check_parse_cost(html_parts);
    for (const html of html_parts) {
        const found = find_links_and_pictures(html, parse_html);
        for (const { url, text, alts, title, download } of found.links) list.add(url, [text.join(""), ...alts, title, download].map(one_line));
        for (const { source, is_tiny } of found.pictures) {
            if (/^data:image\//i.test(source)) pictures.data++;
            else if (/^cid:/i.test(source)) {
                pictures.embedded++;
                shown_content_ids.add(decoded(source.slice("cid:".length)));
            } else if (web_address(source) !== undefined) {
                pictures.remote++;
                if (is_tiny) pictures.remote_tiny++;
            }
        }
    }
    if (html_parts.length === 0) {
        for (const [address] of body_texts(root, "text/plain").join("\n").matchAll(PLAIN_ADDRESS)) {
            const url = web_address(without_sentence_end(address));
            // The address is the only text there is, and an `other` link reports no address.
            if (url !== undefined) list.add(url, []);
        }
    }
    return { ...list.within_limits(), pictures, shown_content_ids };
}

// A link written as its own address, or as the address of a mail link, already shows where it leads.
const shows_its_target = (text: string, target: string): boolean => [target, target.replace(/^mailto:/i, ""), target.replace(/\/$/, "")].includes(text.trim());

const WEB_SOURCE = /^(?:https?:|\/\/)/i;
// The pictures that travel in the message. A stored mail part's address holds a path of this computer.
const EMBEDDED_SOURCE = /^(?:data|cid|mailbox|imap):/i;

/** What a picture's source is called when it is no web address. Such an address, `file:` above all, can hold a local path, so none is shown. */
function source_kind(source: string): string {
    if (EMBEDDED_SOURCE.test(source)) return "embedded";
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(source)?.[1];
    return scheme === undefined ? "relative address" : `${scheme.toLowerCase()} address`;
}

/** What stands for a picture: every web address it can load from, `srcset` and the sources of a `picture` element among them. */
function picture_marker(picture: Element, attribute: (element: Element, name: string) => string): string {
    const candidates = picture.parentElement?.localName === "picture" ? Array.from(picture.parentElement.querySelectorAll("source")) : [];
    const listed = [picture, ...candidates].flatMap((element) => attribute(element, "srcset").split(/\s+/).map((entry) => entry.replace(/^,+|,+$/g, "")));
    const source = one_line(attribute(picture, "src"));
    const web = [...new Set([source, ...listed].filter((address) => WEB_SOURCE.test(address)))];
    const alt = one_line(attribute(picture, "alt"));
    const named = alt === "" ? "picture" : `picture "${alt}"`;
    return `[${named}: ${web.length > 0 ? web.join(" ") : source_kind(source || (listed[0] ?? ""))}]`;
}

interface OpenLink {
    target: string;
    text: string;
    /** A child element can hide text, as `style` does, so the link's text then proves nothing about what shows. */
    has_element: boolean;
    cell: Element | null;
}

/**
 * The HTML with the target of each link written after its text and a marker in place of each picture, so a conversion to plain text keeps what it would otherwise drop. Throws when the HTML could hold the parser too long.
 * The result holds no formatting tag and no `a`, so neither this parse nor the converter's copies open ones into every later paragraph.
 */
export function html_with_targets(html: string, parse_html: ParseHtml): string {
    check_parse_cost([html]);
    const { parsed, original, is_marker, starts_link, ends_link } = parse_unformatted(html, parse_html);
    const attribute = (element: Element, name: string): string => original(element.getAttribute(name));
    let open: OpenLink | undefined;

    /** Writes the target of the open link with `write`, unless the link's text already is it. */
    const close = (write: (address: string) => void): void => {
        if (open === undefined) return;
        const { target, text, has_element } = open;
        open = undefined;
        if (target !== "" && !target.startsWith("#") && (has_element || !shows_its_target(text, target))) write(` <${target}>`);
    };
    const link_at = (element: Element): OpenLink => ({ target: one_line(attribute(element, "href")), text: "", has_element: false, cell: element.closest("td, th") });

    // Collected before the walk changes the tree.
    const nodes: Node[] = [];
    const walker = parsed.createTreeWalker(parsed.documentElement, 0x1 | 0x4);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) nodes.push(node);

    for (const node of nodes) {
        if (open?.cell && !open.cell.contains(node)) {
            const { cell } = open;
            close((address) => cell.append(address));
        }
        if (node.nodeType !== 1) {
            node.textContent = original(node.textContent);
            if (open) open.text += node.textContent;
            continue;
        }
        const element = node as Element;
        if (starts_link(element) || ends_link(element)) {
            close((address) => element.before(address));
            if (starts_link(element)) open = link_at(element);
        } else {
            if (open) open.has_element = true;
            if (element.localName === "area") element.after(` <${one_line(attribute(element, "href"))}>`);
            if (element.localName === "img") element.replaceWith(picture_marker(element, attribute));
        }
        if (is_marker(element)) element.remove();
    }
    close((address) => parsed.body.append(address));
    return parsed.documentElement.outerHTML;
}
