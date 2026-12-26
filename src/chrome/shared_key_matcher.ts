// What `keys.js` and `pages.js` get in place of `keymap_tree.ts` and `keys/token.ts`: the build swaps the imports (tools/build.mjs), so the source and its tests keep the real files. The names reach the one shared module, `experiment/key_matcher.sys.mjs`.
import type * as KeyMatcher from "../shared/key_matcher.ts";
import type { KeyEventLike } from "../../vendor/desertfox/keys/token.ts";

declare const ChromeUtils: { importESModule(url: string): typeof KeyMatcher };
declare const Services: { io: { getProtocolHandler(scheme: "resource"): { QueryInterface(iface: unknown): { setSubstitution(root: string, uri: unknown): void } } } };
declare const Ci: { nsIResProtocolHandler: unknown };

/** The Extension object of one add-on load. Every Experiment API of that load gets the same one. */
export interface LoadedExtension {
    rootURI: unknown;
    callOnClose(closer: { close(): void }): void;
    desertbird_key_matcher_root?: string;
}

// Either bundle can load first, so the first one names the root and leaves the name on the Extension object for the other. The name is new each load: the module cache keys on the URL, so a reloaded add-on under the old name would get the old module. The page actor keeps a root of its own, which its `stop` drops, so stopping the actor never pulls the matcher away.
export function key_matcher_root(extension: LoadedExtension): string {
    if (extension.desertbird_key_matcher_root) return extension.desertbird_key_matcher_root;
    const root = `desertbird-keys-${Date.now()}`;
    const resource = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
    resource.setSubstitution(root, extension.rootURI);
    extension.desertbird_key_matcher_root = root;
    extension.callOnClose({ close: () => resource.setSubstitution(root, null) });
    return root;
}

let key_matcher_module: typeof KeyMatcher | null = null;

/** Loads the shared module for this bundle. Call it before the first key tree arrives. */
export function load_shared_key_matcher(context: { extension: unknown }): void {
    const root = key_matcher_root(context.extension as LoadedExtension);
    key_matcher_module ??= ChromeUtils.importESModule(`resource://${root}/experiment/key_matcher.sys.mjs`);
}

const loaded = (): typeof KeyMatcher => {
    if (!key_matcher_module) throw new Error("the shared key matcher is not loaded");
    return key_matcher_module;
};

export const NORMAL_MODE: typeof KeyMatcher.NORMAL_MODE = "normal";
export const matcher_for_tree: typeof KeyMatcher.matcher_for_tree = (tree) => loaded().matcher_for_tree(tree);
export const is_plain_printable: typeof KeyMatcher.is_plain_printable = (token) => loaded().is_plain_printable(token);
export const report_of: typeof KeyMatcher.report_of = (result) => loaded().report_of(result);
export const event_to_token = (event: KeyEventLike): string | null => loaded().event_to_token(event);
