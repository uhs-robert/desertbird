// A compose window that keeps its details, so a later read sees what an earlier set or a typed change left. `type_in` stands for the owner typing between two reads.

export interface FakeComposeDetails {
    identityId: string;
    to: unknown[];
    cc: unknown[];
    subject: string;
    isPlainText: boolean;
    body: string;
    plainTextBody: string;
}

export function fake_compose_windows(windows: Record<number, { tab_id: number; details: FakeComposeDetails }>) {
    const calls: string[] = [];
    const by_tab = new Map(Object.values(windows).map((entry) => [entry.tab_id, entry.details]));
    const api = {
        compose: {
            getComposeDetails: async (tab_id: number) => {
                calls.push(`get ${tab_id}`);
                const details = by_tab.get(tab_id);
                if (details === undefined) throw new Error("no such tab");
                return structuredClone(details);
            },
        },
        identities: { get: async (id: string) => (calls.push(`identity ${id}`), id === "id1" ? { email: "me@work.example" } : undefined) },
        tabs: { query: async ({ windowId }: { windowId: number }) => (calls.push(`tabs ${windowId}`), windows[windowId] === undefined ? [] : [{ id: windows[windowId].tab_id }]) },
        // The real converter also drops markup. A tag strip and entity-free text is enough for these fixtures.
        messengerUtilities: { convertToPlainText: async (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<br\s*\/?>|<\/(p|div|pre)>/g, "\n").replace(/<[^>]*>/g, "") },
    };
    return { api, calls, type_in: (window_id: number, change: Partial<FakeComposeDetails>) => Object.assign(windows[window_id]!.details, change) };
}

export const plain_details = (plain_text_body: string, extra: Partial<FakeComposeDetails> = {}): FakeComposeDetails => ({ identityId: "id1", to: ["ann@x.invalid"], cc: [], subject: "Re: hi", isPlainText: true, body: "", plainTextBody: plain_text_body, ...extra });
export const html_details = (body: string, extra: Partial<FakeComposeDetails> = {}): FakeComposeDetails => ({ identityId: "id1", to: ["ann@x.invalid"], cc: [], subject: "Re: hi", isPlainText: false, body, plainTextBody: "", ...extra });
