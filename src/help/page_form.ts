// The small helpers the Settings and Keys views share: element building, a field's problem line and the Enter key.

/** The class of the look sheets for a field. */
export const INPUT_CLASS = "desertfox-settings-input";

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Node[]): HTMLElementTagNameMap[K] {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

export const message_of = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Shows a field's problem under it, or clears it when there is none. */
export function show_problem(input: HTMLElement, message: HTMLElement, problem: string | undefined): void {
    message.textContent = problem ?? "";
    input.setAttribute("aria-invalid", String(problem !== undefined));
}

export const commit_on_enter = (commit: () => unknown) => (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    commit();
};

/** Says something in the status line: a message, and whether it is an error. */
export type Say = (message: string, is_error?: boolean) => void;
