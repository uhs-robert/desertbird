// Find in a document: a message, or an own page. The own page script and the window handler (`parent_pages.ts`) share it. The browser's own `window.find` does the search, the highlight and the scroll to the match, so the finder holds no match list.

interface FindRange {
    startContainer: { nodeType: number; textContent: string | null };
    startOffset: number;
    endContainer: { nodeType: number; textContent: string | null };
    endOffset: number;
}

interface FindSelection {
    removeAllRanges(): void;
    selectAllChildren(node: unknown): void;
    collapseToEnd(): void;
    rangeCount: number;
    getRangeAt(index: number): FindRange;
}

export interface FindWindow {
    find(pattern: string, case_sensitive: boolean, backwards: boolean, wrap: boolean): boolean;
    getSelection(): FindSelection | null;
    focus(): void;
    document: { body: unknown };
}

export interface WordFind {
    /** The word searched for, empty when the message has no selection to take one from. */
    word: string;
    found: boolean;
    /** False when the only match is the word the search started on. */
    other: boolean;
}

export interface Finder {
    /** Finds the first match from the top of the message. False when there is none. */
    start(pattern: string): boolean;
    /** Moves to the next or the previous match of the last pattern, wrapping at the ends. Does nothing before a first find. After a word search it goes the way that search went, so `backwards` is relative to it. */
    step(backwards: boolean): void;
    /** Finds the whole word the selection holds, widened to the word around its start, from the selection in the given direction. */
    start_word(backwards: boolean): WordFind;
}

// A pattern with a capital letter is case sensitive and any other is not, the same rule the command line search uses.
const is_case_sensitive = (pattern: string): boolean => pattern !== pattern.toLowerCase();

const is_word_char = (char: string | undefined): boolean => /[\p{L}\p{N}_]/u.test(char ?? "");

// The letter at an offset of a text node. Another kind of node, or an offset past its text, gives none.
const char_at = ({ nodeType, textContent }: FindRange["startContainer"], offset: number): string | undefined => (nodeType === 3 ? textContent?.[offset] : undefined);

// The wrap is done here and not by the `wrap` flag of `window.find`: in a message tab that flag measured as a no-op, so the search stopped at the last match. The whole-word flag of `window.find` is not used either: the skip below does not depend on Gecko honoring it.
// `window_of` is read on every call: the window handler finds in whichever message the window shows now, so the last pattern carries over to the next message.
export function create_finder(window_of: () => FindWindow): Finder {
    let pattern = "";
    let whole_word = false;
    // The direction of a word search: `n` goes the way it started and `N` the other way.
    let reversed = false;
    const range = () => window_of().getSelection()?.getRangeAt(0);

    const find_once = (backwards: boolean) => window_of().find(pattern, is_case_sensitive(pattern), backwards, false);

    function find_wrapping(backwards: boolean): boolean {
        if (find_once(backwards)) return true;
        // No match beyond the selection. Put the selection at the far end and search again.
        const window = window_of();
        const selection = window.getSelection();
        if (backwards) {
            selection?.selectAllChildren(window.document.body);
            selection?.collapseToEnd();
        } else selection?.removeAllRanges();
        return find_once(backwards);
    }

    function seek(backwards: boolean): boolean {
        // The cap of 200 matches keeps a message full of a longer word from holding the script.
        for (let left = 200; left-- && find_wrapping(backwards); ) {
            const { startContainer, startOffset, endContainer, endOffset } = range()!;
            if (!whole_word || !(is_word_char(char_at(startContainer, startOffset - 1)) || is_word_char(char_at(endContainer, endOffset)))) return true;
        }
        return false;
    }

    return {
        start(next_pattern) {
            pattern = next_pattern;
            whole_word = reversed = false;
            const window = window_of();
            window.getSelection()?.removeAllRanges();
            // The command line took the focus. Moving it back into the page is what lets n and N reach the page script of an own page. In a message view it only moves the focus into the body.
            window.focus();
            return find_once(false);
        },
        step(backwards) {
            if (pattern !== "") seek(backwards !== reversed);
        },
        start_word(backwards) {
            // The word around the start of the selection, which a text node holds. After a find that is the current match.
            const start = window_of().getSelection()?.rangeCount ? range()! : undefined;
            const text = (start && start.startContainer.nodeType === 3 && start.startContainer.textContent) || "";
            let from = start?.startOffset ?? 0;
            let to = from;
            while (is_word_char(text[from - 1])) from--;
            while (is_word_char(text[to])) to++;
            const word = text.slice(from, to);
            if (!word) return { word, found: false, other: false };
            pattern = word;
            whole_word = true;
            reversed = backwards;
            const found = seek(backwards);
            const landed = found ? range()! : undefined;
            return { word, found, other: !!landed && (landed.startContainer !== start!.startContainer || landed.startOffset !== from) };
        },
    };
}
