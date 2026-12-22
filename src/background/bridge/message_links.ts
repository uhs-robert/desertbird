// The links and pictures of a message that its plain text does not show. The HTML is hostile: it is only parsed into a document that has no window, which loads nothing and runs nothing, and nothing here may insert it anywhere or follow an address.

import { body_texts } from "../handlers/clipboard.ts";
import type { MessagePart } from "../handlers/clipboard.ts";
import { MAX_FIELD_CHARS, clean_line } from "./reads.ts";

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
const visible = (text: string): string => text.replace(/\p{Cf}+/gu, "").replace(/[\s\p{Cc}]+/gu, " ");
const one_line = (text: string | null): string => visible(text ?? "").trim();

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

const path_names_document = (url: URL): boolean => DOCUMENT_NAME.test(decoded(url.pathname.split("/").at(-1) ?? "").trim());

/** Looks into the query too, where a redirect carries the address or the file name it leads to. */
function address_names_document(url: URL): boolean {
    if (path_names_document(url)) return true;
    return [...url.searchParams.values()].some((value) => {
        const nested = web_address(value);
        return DOCUMENT_NAME.test(value.trim()) || (nested !== undefined && path_names_document(nested));
    });
}

/** What the message calls a link. */
interface LinkLabels {
    /** The first label that ends in a document extension, the visible text before the others. */
    document?: string | undefined;
    /** The first label with any text, in the same order. */
    any?: string | undefined;
}

/** The label that names a document is reported, since it says which document. */
function classified(url: URL, labels: LinkLabels): MessageLink {
    const text = clean_line(labels.document ?? labels.any);
    if (labels.document === undefined && !address_names_document(url)) return { kind: "other", text, host: url.host };
    const is_whole = url.href.length <= MAX_ADDRESS_CHARS;
    const downloadable = is_whole && url.protocol === "https:" && url.username === "" && url.password === "";
    return { kind: "document", text, host: url.host, ...(is_whole && { url: url.href }), matched_by: labels.document === undefined ? "address" : "text", downloadable };
}

/** How much a link says. Of two links with one address, such as a preview picture and the file name below it, the one that says more is kept. */
const detail_of = (link: MessageLink): number => (link.kind === "other" ? 0 : link.matched_by === "address" ? 2 : 4) + (link.text === "" ? 0 : 1);

/** One link per address, at the place of its first use. */
function create_link_list() {
    const by_address = new Map<string, MessageLink>();
    return {
        add(url: URL, labels: LinkLabels): void {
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

const LONGEST_EXTENSION_UNITS = 5;

interface OpenLink {
    element: Element;
    url: URL;
    text_from: number;
    text_to: number;
    alts_from: number;
    document_alts_from: number;
    alt?: string | undefined;
    document_alt?: string | undefined;
}

// The parser itself takes quadratic time in two ways that no tree walk can undo: on tags that stay open, and on the attributes of one tag. The slowest input found at these limits takes under 2 s, and the host waits 10 s. A newsletter has far fewer.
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

// The parser copies each of these that is still open into every later paragraph, so a 40 KB mail of them held it for 12 s. `a` is one too, but closes the one before it.
const FORMATTING_TAG = /<(\/?)(b|big|code|em|font|i|nobr|s|small|strike|strong|tt|u)(?=[\s/>])/gi;

/**
 * Parses with every formatting tag renamed to an unknown one, which the parser copies nowhere. No link or picture depends on them.
 * The new names start with a random mark. The same letters can stand in an attribute or a text, and `original` takes the mark out again there.
 */
function parse_unformatted(html: string, parse_html: ParseHtml): { parsed: Document; original: (text: string | null) => string | null } {
    const mark = `x${globalThis.crypto.randomUUID()}-`;
    return { parsed: parse_html(html.replace(FORMATTING_TAG, `<$1${mark}$2`)), original: (text) => text?.replaceAll(mark, "") ?? null };
}

type ReadAttribute = (element: Element, name: string) => string | null;

/**
 * Walks the document once and answers its web links with their labels, and its pictures.
 * Links can nest, inside a table cell for example, and hundreds of them can hold the same text. Reading `textContent` or the pictures of each would then cost far more than the size of the message, so each link only marks where its text and pictures begin and end.
 */
function walk(parsed: Document, original: (text: string | null) => string | null, attribute: ReadAttribute): { links: { url: URL; labels: LinkLabels }[]; pictures: Element[] } {
    const chunks: string[] = [];
    let text_length = 0;
    let ends_in_space = true;
    const alts: string[] = [];
    const document_alts: string[] = [];
    const pictures: Element[] = [];
    const links: OpenLink[] = [];
    const open: OpenLink[] = [];

    const enter = (node: Node): void => {
        if (node.nodeType === node.TEXT_NODE || node.nodeType === node.CDATA_SECTION_NODE) {
            let text = visible(original(node.nodeValue) ?? "");
            if (ends_in_space && text.startsWith(" ")) text = text.slice(1);
            if (text === "") return;
            chunks.push(text);
            text_length += text.length;
            ends_in_space = text.endsWith(" ");
            return;
        }
        if (node.nodeType !== node.ELEMENT_NODE) return;
        const element = node as Element;
        if (element.localName === "img") {
            pictures.push(element);
            const alt = one_line(attribute(element, "alt"));
            if (alt !== "") alts.push(alt);
            if (DOCUMENT_NAME.test(alt)) document_alts.push(alt);
        } else if (element.localName === "a" || element.localName === "area") {
            const url = web_address(attribute(element, "href"));
            if (url === undefined) return;
            const link: OpenLink = { element, url, text_from: text_length, text_to: text_length, alts_from: alts.length, document_alts_from: document_alts.length };
            links.push(link);
            open.push(link);
        }
    };
    const leave = (node: Node): void => {
        const link = open.at(-1);
        if (link?.element !== node) return;
        open.pop();
        link.text_to = text_length;
        // The lists only grow, so an entry past the start of the link belongs to a picture inside it.
        link.alt = alts[link.alts_from];
        link.document_alt = document_alts[link.document_alts_from];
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

    const all_text = chunks.join("");
    const labels_of = ({ element, text_from, text_to, alt, document_alt }: OpenLink): LinkLabels => {
        // `clean_line` keeps `MAX_FIELD_CHARS` characters of at most two code units each. One more unit covers a leading space.
        const text = all_text.slice(text_from, Math.min(text_to, text_from + 2 * MAX_FIELD_CHARS + 1)).trim();
        // The runs of white space are single spaces, so one more unit covers a trailing one.
        const text_end = all_text.slice(Math.max(text_from, text_to - LONGEST_EXTENSION_UNITS - 1), text_to).trim();
        const title = one_line(attribute(element, "title"));
        const download = one_line(attribute(element, "download"));
        const document = DOCUMENT_NAME.test(text_end) ? text : [document_alt, title, download].find((label) => label !== undefined && DOCUMENT_NAME.test(label));
        return { document, any: [text, alt, title, download].find((label) => label !== undefined && label !== "") };
    };
    return { links: links.map((link) => ({ url: link.url, labels: labels_of(link) })), pictures };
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
const picture_source = (picture: Element, attribute: ReadAttribute): string => (attribute(picture, "src") ?? attribute(picture, "srcset")?.trim().split(/[\s,]/)[0] ?? "").trim();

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
        const { parsed, original } = parse_unformatted(html, parse_html);
        const attribute: ReadAttribute = (element, name) => original(element.getAttribute(name));
        const found = walk(parsed, original, attribute);
        for (const { url, labels } of found.links) list.add(url, labels);
        for (const picture of found.pictures) {
            const source = picture_source(picture, attribute);
            if (/^data:image\//i.test(source)) pictures.data++;
            else if (/^cid:/i.test(source)) {
                pictures.embedded++;
                shown_content_ids.add(decoded(source.slice("cid:".length)));
            } else if (web_address(source) !== undefined) {
                pictures.remote++;
                if (is_tiny(picture)) pictures.remote_tiny++;
            }
        }
    }
    if (html_parts.length === 0) {
        for (const [address] of body_texts(root, "text/plain").join("\n").matchAll(PLAIN_ADDRESS)) {
            const url = web_address(without_sentence_end(address));
            // The address is the only text there is, and an `other` link reports no address.
            if (url !== undefined) list.add(url, {});
        }
    }
    return { ...list.within_limits(), pictures, shown_content_ids };
}
