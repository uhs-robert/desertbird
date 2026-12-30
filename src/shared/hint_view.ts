// The document shapes of the hint modes and the check that a target is on screen, which the own page script and the `hints` Experiment share. The page script draws its own labels: its bundle has no room for a general drawing.

export type HintBox = { top: number; left: number; width: number; height: number };

export interface HintElement {
    getBoundingClientRect(): HintBox;
    /** One box per line of a wrapped element, in text order. */
    getClientRects(): Iterable<HintBox>;
    contains(other: unknown): boolean;
    /** Moves the keyboard focus to the element. A link then takes a real Enter, which Thunderbird handles as a click on it. */
    focus(): void;
    /** A script click. Only a page of the add-on uses it, where `open` is the one to decide. */
    click(): void;
    matches(selector: string): boolean;
    /** Set on a link: the absolute address. */
    href?: string;
    textContent?: string | null;
    /** False once the element left its document, as when another message replaced the one shown. */
    isConnected?: boolean;
}

/** What a click can act on in a mail. Scripts never run in a mail, so there are no handlers to find. */
export const CLICKABLE = "a[href], button:not(:disabled), input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [role=button]";

/** What a pick in a mail opens with a trusted Enter. A form control only gets the focus, since Enter in a field would submit or break a line. */
export const OPENABLE = "a[href], button";

export interface HintLabelNode {
    textContent: string | null;
    style: { cssText: string };
    remove(): void;
    append(...children: HintLabelNode[]): void;
    /** The labels live in a closed shadow root, so no rule of the document's style sheet reaches them. */
    attachShadow(init: { mode: "closed" }): { append(...children: HintLabelNode[]): void };
}

export interface HintDocument {
    querySelectorAll(selector: string): Iterable<HintElement>;
    elementFromPoint(x: number, y: number): unknown;
    createElement(name: string): HintLabelNode;
    documentElement: { append(child: HintLabelNode): void };
}

export interface HintWindow {
    innerHeight: number;
    innerWidth: number;
    document: HintDocument;
    getComputedStyle(element: HintElement): { display: string; visibility: string; opacity: string };
}

/** Where a mouse would hit the element: its first line box that is on screen with the element on top at the box's centre. A page can hide an element or stack it under another, and such an element gets no box. The bounding box of a wrapped link will not do, since its centre can fall on the text beside the link. */
export function shown_box(window: HintWindow, element: HintElement, at = (x: number, y: number): unknown => window.document.elementFromPoint(x, y)): HintBox | undefined {
    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) return;
    for (const box of element.getClientRects()) {
        if (!(box.width > 0 && box.height > 0 && box.top < window.innerHeight && box.top + box.height > 0 && box.left < window.innerWidth && box.left + box.width > 0)) continue;
        const hit = at(box.left + box.width / 2, (Math.max(box.top, 0) + Math.min(box.top + box.height, window.innerHeight)) / 2);
        if (hit === element || element.contains(hit)) return box;
    }
}
