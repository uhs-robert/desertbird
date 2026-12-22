// The links and pictures of a message that its plain text does not show. The HTML is hostile: it is only parsed into a document that has no window, which loads nothing and runs nothing, and nothing here may insert it anywhere or follow an address.

import { body_texts } from "../handlers/clipboard.ts";
import type { MessagePart } from "../handlers/clipboard.ts";
import { clean_line } from "./reads.ts";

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

const one_line = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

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

/** `labels` holds what the message calls the link, the visible text first. The one that names a document is reported, since it says which document. */
function classified(url: URL, labels: string[]): MessageLink {
    const document_label = labels.find((label) => DOCUMENT_NAME.test(label));
    const text = clean_line(document_label ?? labels.find((label) => label !== ""));
    if (document_label === undefined && !address_names_document(url)) return { kind: "other", text, host: url.host };
    const is_whole = url.href.length <= MAX_ADDRESS_CHARS;
    const downloadable = is_whole && url.protocol === "https:" && url.username === "" && url.password === "";
    return { kind: "document", text, host: url.host, ...(is_whole && { url: url.href }), matched_by: document_label === undefined ? "address" : "text", downloadable };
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

function labels_of(link: Element): string[] {
    const picture_texts = [...link.querySelectorAll("img[alt]")].map((picture) => picture.getAttribute("alt"));
    return [link.textContent, ...picture_texts, link.getAttribute("title"), link.getAttribute("download")].map(one_line);
}

const TINY_ATTRIBUTE = /^[0-2](?:\.\d+)?(?:px)?$/i;
const TINY_STYLE = /(?:^|;)\s*(?:width|height)\s*:\s*[0-2](?:\.\d+)?(?:px)?\s*(?:!|;|$)/i;
const is_tiny = (picture: Element): boolean =>
    ["width", "height"].some((side) => TINY_ATTRIBUTE.test((picture.getAttribute(side) ?? "").trim())) || TINY_STYLE.test(picture.getAttribute("style") ?? "");

/** The first address of a `srcset` stands in for a missing `src`. */
const picture_source = (picture: Element): string => (picture.getAttribute("src") ?? picture.getAttribute("srcset")?.trim().split(/[\s,]/)[0] ?? "").trim();

const PLAIN_ADDRESS = /https?:\/\/[^\s<>"]+/gi;

/** Trailing punctuation belongs to the sentence around the address. A `/[...]+$/` in its place takes quadratic time on a long run of dots. */
function without_sentence_end(address: string): string {
    let end = address.length;
    while (end > 0 && ".,;:!?)]}'".includes(address.charAt(end - 1))) end--;
    return address.slice(0, end);
}

/** Reads every HTML part, also when the message has a plain part that `plain_body` prefers. A message with no HTML has the addresses in its plain text instead. */
export function scan_message(root: MessagePart, parse_html: ParseHtml): MessageContents {
    const list = create_link_list();
    const pictures: PictureCounts = { remote: 0, remote_tiny: 0, data: 0, embedded: 0 };
    const shown_content_ids = new Set<string>();
    const html_parts = body_texts(root, "text/html").filter((html) => html.trim() !== "");
    for (const html of html_parts) {
        const parsed = parse_html(html);
        for (const link of parsed.querySelectorAll("a[href], area[href]")) {
            const url = web_address(link.getAttribute("href"));
            if (url !== undefined) list.add(url, labels_of(link));
        }
        for (const picture of parsed.querySelectorAll("img")) {
            const source = picture_source(picture);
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
            if (url !== undefined) list.add(url, []);
        }
    }
    return { ...list.within_limits(), pictures, shown_content_ids };
}
