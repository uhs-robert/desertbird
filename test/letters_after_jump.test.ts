// Keys that arrive inside the focus call of a field jump: by key from the compose normal mode, and from outside through `act`. `field_vim_fast_keys.test.ts` has the jumps by key out of vim mode.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compose_tree, compose_window, setup } from "./support/compose_window.ts";
import type { FakeCompose } from "./support/compose_window.ts";
import { stub_copy_encoder } from "./support/fake_body.ts";
import { settle } from "./support/macro_window.ts";

const JUMPS = [["s", "subject"], ["t", "to"], ["c", "cc"], ["b", "bcc"], ["m", "body"]] as const;

/** Runs `inside` at the end of the next focus move, where Thunderbird lets key events in. */
function let_in(compose: FakeCompose, inside: () => void): void {
    const { window } = compose;
    let is_waiting = true;
    const wrap = <Args extends unknown[]>(own: (...args: Args) => void) => (...args: Args) => {
        own(...args);
        if (is_waiting) ((is_waiting = false), inside());
    };
    window.showAndFocusAddressRow = wrap(window.showAndFocusAddressRow);
    window.focusMsgBody = wrap(window.focusMsgBody);
    const find = window.document.getElementById;
    window.document.getElementById = (id: string) => {
        const found = find(id) as { focus(): void } | null;
        return (id === "msgSubject" && found ? Object.assign(found, { focus: wrap(found.focus) }) : found) as never;
    };
}

for (const [letter, field] of JUMPS) {
    test(`letters that arrive while g ${letter} moves the focus type in the new field and run nothing`, async () => {
        const compose = compose_window(1);
        const { emitted, done } = await setup([compose]);
        try {
            compose.focus(field === "body" ? "subject" : "body");
            compose.press("Escape");
            const seen: [boolean, string | undefined][] = [];
            let_in(compose, () => [..."qesgi"].forEach((key) => seen.push([compose.press(key).cancelled, compose.window.document.activeElement?.id])));
            compose.press("g");
            compose.press(letter);
            compose.run_timers();
            assert.deepEqual(seen, Array(5).fill([false, compose.fields[field].id]));
            assert.deepEqual([compose.commands, emitted, compose.label()], [[], [], "-- INSERT --"]);
        } finally {
            done();
        }
    });
}

test("an Escape that arrives in a jump ends in normal mode", async () => {
    const compose = compose_window(1);
    const { done } = await setup([compose]);
    try {
        compose.press("Escape");
        let after = false;
        let_in(compose, () => (compose.press("a"), compose.press("Escape"), (after = compose.press("x").cancelled)));
        compose.press("g");
        compose.press("s");
        assert.deepEqual([compose.label(), after], ["-- NORMAL --", true]);
    } finally {
        done();
    }
});

test("an Escape in a jump starts vim mode with vim_on_escape on", async () => {
    const compose = compose_window(1);
    const { done } = await setup([compose], { vim_on_escape: true });
    try {
        compose.focus("subject");
        compose.press("Escape");
        compose.press("Escape");
        let_in(compose, () => void compose.press("Escape"));
        compose.press("g");
        compose.press("t");
        assert.match(compose.label()!, /VIM \[N\]/);
    } finally {
        done();
    }
});

test("Ctrl+Enter in a jump passes at once", async () => {
    const compose = compose_window(1);
    const { done } = await setup([compose]);
    try {
        compose.press("Escape");
        let cancelled = true;
        let_in(compose, () => (cancelled = compose.press("Enter", { ctrlKey: true }).cancelled));
        compose.press("g");
        compose.press("s");
        assert.equal(cancelled, false);
    } finally {
        done();
    }
});

for (const from_vim of [false, true]) {
    test(`letters that arrive while act moves the focus go to the new field, from ${from_vim ? "vim" : "normal"} mode`, async () => {
        const compose = compose_window(1);
        const { api, done } = await setup([compose]);
        try {
            const { subject } = compose.fields;
            compose.focus("to");
            if (from_vim) compose.press("n", { altKey: true });
            else compose.press("Escape");
            // What a field does with a key that nobody took.
            let_in(compose, () => [..."xq"].forEach((key) => compose.press(key).cancelled || subject.exec("insertText", key)));
            await api.act({ windowId: 1, action: "focus", field: "subject" });
            assert.deepEqual([subject.value, compose.label()], ["xq", "-- INSERT --"]);
        } finally {
            done();
        }
    });
}

test("two jumps typed at once each get their own letters, the second from inside the focus call of the first", async () => {
    const compose = compose_window(1);
    const { done } = await setup([compose]);
    try {
        const { subject, to } = compose.fields;
        const type = (keys: string[]) => keys.forEach((key) => compose.press(key).cancelled || (compose.window.document.activeElement as typeof subject).exec("insertText", key));
        compose.press("Escape");
        let_in(compose, () => type(["q", "Escape", "g", "t", "s"]));
        type(["g", "s", "i"]);
        assert.deepEqual([subject.value, to.value, compose.label()], ["q", "si", "-- INSERT --"]);
    } finally {
        done();
    }
});

test("after vim mode was used and left, a jump still leaves its letters to the field", async () => {
    const compose = compose_window(1);
    const { done } = await setup([compose]);
    try {
        const { subject } = compose.fields;
        compose.focus("to");
        compose.press("n", { altKey: true });
        compose.press("Escape");
        assert.equal(compose.label(), "-- NORMAL --");
        let_in(compose, () => [..."xq"].forEach((key) => compose.press(key).cancelled || subject.exec("insertText", key)));
        compose.press("g");
        compose.press("s");
        assert.deepEqual([subject.value, compose.label()], ["xq", "-- INSERT --"]);
    } finally {
        done();
    }
});

test("act from vim mode drops the keys that waited for a put, and keeps the ones that arrive in the jump", async () => {
    const compose = compose_window(1);
    const { api, done } = await setup([compose]);
    const { subject, to } = compose.fields;
    subject.value = "hello";
    compose.focus("subject");
    compose.press("n", { altKey: true });
    const stub = stub_copy_encoder();
    let reads = 0;
    try {
        stub.clipboard.flavors = new Map([["text/plain", "Z"]]);
        stub.clipboard.on_read = () => {
            if (reads++) return;
            ["x", "w"].forEach((key) => compose.press(key));
            let_in(compose, () => void compose.press("a"));
            void api.act({ windowId: 1, action: "focus", field: "to" });
        };
        for (const key of '"+P') compose.press(key);
        for (let turn = 0; turn < 4; turn++) (await settle(), compose.run_timers());
    } finally {
        stub.restore();
        done();
    }
    assert.ok(reads);
    assert.deepEqual([subject.value, to.value], ["hello", "a"]);
});
