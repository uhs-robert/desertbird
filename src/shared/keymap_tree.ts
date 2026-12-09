// Turns the keymap tree as data into the input of the vendored key matcher. The chrome runtimes and the own page script all walk a tree the background compiled, so they share this.

import { COMPILED_KEYMAP_VERSION } from "../../vendor/desertfox/prefix_tree.ts";
import type { CompiledKeymap, TreeBranch } from "../../vendor/desertfox/prefix_tree.ts";
import type { MatchResult } from "../../vendor/desertfox/keys/matcher.ts";
import { create_matcher } from "../../vendor/desertfox/keys/matcher.ts";

/** The one mode both sides match in. */
export const NORMAL_MODE = "normal";

export function read_root(tree: { version: number; root: unknown }): TreeBranch {
    if (tree.version !== COMPILED_KEYMAP_VERSION) throw new Error(`keymap version ${String(tree.version)} is not ${COMPILED_KEYMAP_VERSION}`);
    const root = tree.root as Partial<TreeBranch> | null;
    if (typeof root !== "object" || root === null || root.kind !== "branch" || typeof root.children !== "object" || root.children === null) {
        throw new Error("keymap root is not a branch");
    }
    return root as TreeBranch;
}

// The matcher reads only `modes`, so the rest of a compiled keymap is never built here.
const keymap_of = (root: TreeBranch): CompiledKeymap => ({ format_version: COMPILED_KEYMAP_VERSION, modes: { [NORMAL_MODE]: root } }) as CompiledKeymap;

// The vendored matcher cannot step back, so Backspace on a half-typed sequence resets it and types the kept keys again, as DesertFox does in its key flow. It lives here, not in the vendored matcher, so the vendor copy stays a pin and both key runtimes share one copy. The answer is the pending result of the shorter prefix (an empty one when nothing is kept), so a caller cancels the key and reports the prefix with no code of its own.
// The vendored matcher opens a hold on Space in any group with no Space child: each leaf of the group runs and the walk stays in the group. Only a group the background flagged `hold` keeps it (see `HOLD_GROUPS`). In any other group a held `d` would leave every lone `d` deleting, so the prefix drops and Space is typed again: it falls to the root binding.
export function matcher_for_tree(tree: { version: number; root: unknown }) {
    const inner = create_matcher(keymap_of(read_root(tree)));
    // `opened` is the answer to the Space that opened the hold in force. A repeat answers it again: a held leaf in `last` would run once more.
    let last: MatchResult | undefined, opened: MatchResult | undefined;
    // `repeat` is true for an auto-repeat keydown. The repeat of the Space that opened or ended a hold changes nothing: only a distinct press ends the hold.
    const feed = (mode: string, token: string, repeat?: boolean): MatchResult => {
        // Each field is absent from the kinds that lack it (`held_` from a no match, `ended_` from the others), so each reads with no kind check.
        const { kind_, typed_, keys, held_, ended_ } = (last ?? {}) as { kind_?: string; typed_?: string[]; keys?: string[]; held_?: string[]; ended_?: true };
        if (repeat && token === "<Space>" && (held_ ? (last = opened) : ended_)) return last!;
        if (token !== "<Backspace>" || !(kind_ === "pending" || held_)) {
            last = inner.feed(mode, token);
            if (last.kind_ === "pending" && last.held_ && token === "<Space>") {
                if ((last.node as { hold?: true }).hold) opened = last;
                else (inner.reset(), (last = inner.feed(mode, token)));
            }
            return last;
        }
        // In the held group itself (after a held leaf, which has no `typed_`, or with no key typed past the group) Backspace keeps every key, since the matcher left the hold Space out of them. It types the group again with no hold, so the hold ends and the group stays.
        const kept = held_ && !typed_?.[held_.length] ? keys! : keys!.slice(0, -1);
        inner.reset();
        last = undefined;
        for (const key of kept) last = inner.feed(mode, key);
        // Nothing kept: the answer is not remembered, so the next Backspace is an ordinary key.
        return last ?? ({ kind_: "pending", typed_: [], keys: [] } as unknown as MatchResult);
    };
    return { feed, reset: () => ((last = undefined), inner.reset()) };
}

/** What a key runtime tells the hud after a key: the typed prefix, or none when the sequence ended, and `held` while a hold keeps the group open. A leaf run in a hold reports its group, so the panel stays up. */
// Only a pending result has `typed_` and a no match has no `held_`, so the fields read with no kind check: a held leaf reports its group.
export const report_of = (result: MatchResult & { typed_?: string[]; held_?: string[] }): { keys: string[]; held?: true } => ({ keys: result.typed_ ?? result.held_ ?? [], ...(result.held_ && { held: true as const }) });

/** A plain printable key is one character. Named keys (Enter, Escape, arrows, Tab, Space) have a token in angle brackets, so they pass through. */
export const is_plain_printable = (token: string): boolean => [...token].length === 1;
