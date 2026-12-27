// Tells the key runtime when a command it waits for is done, so the keys typed behind a folder jump run on the new folder. A command without a `waitId` runs as it is.

import type { KeysCommandSettledArgs, KeysInvocation } from "../shared/protocol.ts";

/** The slowest folder jump measured took 342 ms. Longer than this, and late keys would surprise more than lost ones. */
export const COMMAND_WAIT_MS = 2000;

export interface KeyWaitDeps {
    /** Runs the command, reports its failure and answers whether it ran. */
    run(invocation: KeysInvocation): Promise<boolean>;
    opens_folder(invocation: KeysInvocation): boolean;
    /** Resolves once the thread list of the shown folder can take a key. */
    list_ready(window_id: number): Promise<boolean>;
    settled(args: KeysCommandSettledArgs): Promise<boolean>;
    say_keys_dropped(window_id: number): void;
    /** Milliseconds of a clock that never steps back. */
    now(): number;
    timers: { set(run: () => void, ms: number): unknown; clear(handle: unknown): void };
}

export function create_key_waits(deps: KeyWaitDeps) {
    async function finish(invocation: KeysInvocation): Promise<boolean> {
        const ran = await deps.run(invocation);
        // A folder jump is over when the list has its rows: a folder Thunderbird has not read yet shows an empty list first.
        return ran && deps.opens_folder(invocation) ? deps.list_ready(invocation.windowId) : ran;
    }

    return {
        /** Runs the command of a key. With a `waitId`, the key runtime hears once how it ended: done, failed, or still running at the limit. */
        async run(invocation: KeysInvocation): Promise<void> {
            const { waitId, windowId } = invocation;
            if (waitId === undefined) return void (await deps.run(invocation));
            const started_at = deps.now();
            let timer: unknown;
            const time_limit = new Promise<"late">((resolve) => (timer = deps.timers.set(() => resolve("late"), COMMAND_WAIT_MS)));
            let outcome: boolean | "late" = false;
            try {
                outcome = await Promise.race([finish(invocation), time_limit]);
                // After a pause of the app, the end of the command can be handled before the overdue timer.
                if (deps.now() - started_at >= COMMAND_WAIT_MS) outcome = "late";
            } finally {
                deps.timers.clear(timer);
                const dropped = await deps.settled({ waitId, ok: outcome === true });
                // A failed command has its own message.
                if (outcome !== false && dropped) deps.say_keys_dropped(windowId);
            }
        },
    };
}
