// Where the owner's own text sits in a plain-text compose body. The HTML side is `user_part()` in `compose_markdown.ts`; this is its plain counterpart.
// A forward separator line starts the forwarded message, which is third-party text to the end of the body. A quote is the run of lines starting with `>` with its attribution line (the line above that ends with a colon). The signature is everything from the last `-- ` line. The owner's text is the non-blank run above or below the quote.

const SIGNATURE_LINE = /^-- ?$/;
const QUOTE_LINE = /^>/;
const FORWARD_SEPARATOR = /^-{4,}\s*(?:Forwarded Message|Original Message)\s*-{4,}\s*$/i;

/** `before + own + after` is always the whole body. `own` is empty when nothing is written, and then `before` ends where the owner's cursor line goes: below the quote when there is one, else at the top. */
export interface PlainSplit {
    before: string;
    own: string;
    after: string;
}

/** The text of the quote and the signature, without the owner's text, the two sides a blank line apart. */
export const rest_of = ({ before, after }: PlainSplit): string => [before.trim(), after.trim()].filter((part) => part !== "").join("\n\n");

const is_blank = (line: string): boolean => line.trim() === "";

/**
 * Splits `body`, or returns undefined when the owner wrote on both sides of the quote or inside it.
 * `signature` is the identity's own plain-text signature. With reply on top and the signature above the quote, Thunderbird writes it with no `-- ` line, so it counts as the signature, and not as the owner's text, only when its lines stand whole and exactly directly above the quote (or the forward), with nothing but blank lines between. It is never searched for.
 */
export function split_plain_text(body: string, signature = ""): PlainSplit | undefined {
    // The forwarded message has no `>` prefix and may hold its own signature line, so it is cut off before the quote and signature rules look at the body.
    const separator_at = body.split("\n").findIndex((line) => FORWARD_SEPARATOR.test(line));
    if (separator_at === -1) return split_head(body, signature, false);
    const head_length = body.split("\n").slice(0, separator_at).reduce((length, line) => length + line.length + 1, 0);
    const split = split_head(body.slice(0, head_length), signature, true);
    return split === undefined ? undefined : { ...split, after: split.after + body.slice(head_length) };
}

/** `lines` with every `-- ` line that sits inside the identity's own signature made unable to match, so a signature that holds its own marker line is not cut at that inner line. The lengths stay, so offsets still fit. */
function without_inner_markers(lines: string[], signature: string): string[] {
    const wanted = signature.replace(/\r\n?/g, "\n").trim().split("\n").map((line) => line.trimEnd());
    if (!wanted.some((line) => SIGNATURE_LINE.test(line))) return lines;
    const masked = [...lines];
    for (let first = 0; first + wanted.length <= lines.length; first++) {
        if (!wanted.every((line, step) => lines[first + step]!.replace(/\r$/, "").trimEnd() === line)) continue;
        for (let step = 1; step < wanted.length; step++) if (SIGNATURE_LINE.test(wanted[step]!)) masked[first + step] = "-x ".slice(0, lines[first + step]!.length).padEnd(lines[first + step]!.length, "x");
    }
    return masked;
}

/** The first line of the signature block that ends the last written line above `anchor_line`, or undefined when those lines are not exactly the signature. */
function signature_start_above(lines: string[], anchor_line: number, signature: string): number | undefined {
    const wanted = signature.replace(/\r\n?/g, "\n").trim().split("\n").map((line) => line.trimEnd());
    if (wanted.length === 1 && wanted[0] === "") return undefined;
    let last = anchor_line - 1;
    while (last >= 0 && is_blank(lines[last]!)) last--;
    const first = last - wanted.length + 1;
    if (first < 0) return undefined;
    return wanted.every((line, step) => lines[first + step]!.replace(/\r$/, "").trimEnd() === line) ? first : undefined;
}

function split_head(body: string, signature: string, forwarded: boolean): PlainSplit | undefined {
    const lines = body.split("\n");
    const offsets: number[] = [];
    let offset = 0;
    for (const line of lines) {
        offsets.push(offset);
        offset += line.length + 1;
    }
    const slice = (from_line: number, to_line: number): string => body.slice(offsets[from_line] ?? body.length, to_line >= lines.length ? body.length : offsets[to_line]);

    const signature_at = without_inner_markers(lines, signature).findLastIndex((line) => SIGNATURE_LINE.test(line.replace(/\r$/, "")));
    const text_end = signature_at === -1 ? lines.length : signature_at;
    const quoted = lines.flatMap((line, index) => (index < text_end && QUOTE_LINE.test(line) ? [index] : []));
    let quote_start = quoted[0] ?? text_end;
    const quote_end = (quoted.at(-1) ?? text_end - 1) + 1;
    // Only a line that closes with a colon is an attribution line, so ordinary text above the quote stays the owner's.
    if (quoted.length > 0 && quote_start > 0 && lines[quote_start - 1]!.trim().endsWith(":")) quote_start -= 1;
    // A line between two quote lines that is not a quote line is an answer written inside the quote.
    for (let index = quote_start; index < quote_end; index++) if (!QUOTE_LINE.test(lines[index]!) && !is_blank(lines[index]!) && index !== quote_start) return undefined;

    const written = (from_line: number, to_line: number): { first: number; last: number } | undefined => {
        const inside = Array.from({ length: Math.max(0, to_line - from_line) }, (_, step) => from_line + step).filter((index) => !is_blank(lines[index]!));
        return inside.length === 0 ? undefined : { first: inside[0]!, last: inside.at(-1)! };
    };
    const anchor_line = quoted.length > 0 ? quote_start : forwarded ? lines.length : undefined;
    const signature_start = anchor_line === undefined ? undefined : signature_start_above(lines, anchor_line, signature);
    // A signature with its `-- ` line keeps the marker: the marker line ends the text, and the marker-less match must not reach past it.
    const above = written(0, Math.min(signature_start ?? quote_start, quote_start));
    const below = written(quote_end, text_end);
    if (above !== undefined && below !== undefined) return undefined;
    const own = above ?? below;
    if (own !== undefined) {
        const own_start = offsets[own.first]!;
        const own_end = offsets[own.last]! + lines[own.last]!.length;
        return { before: body.slice(0, own_start), own: body.slice(own_start, own_end), after: body.slice(own_end) };
    }
    // Blank lines above the attribution mean a reply written on top, as Thunderbird opens it then. Without them the cursor goes below the quote. The HTML path decides the same way.
    const cursor_line = quoted.length > 0 && quote_start === 0 ? quote_end : 0;
    return { before: slice(0, cursor_line), own: "", after: slice(cursor_line, lines.length) };
}
