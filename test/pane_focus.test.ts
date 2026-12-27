import assert from "node:assert/strict";
import { test } from "node:test";
import { check_args } from "../vendor/desertfox/registry/check_args.ts";
import { registry } from "../src/background/commands/index.ts";
import { app_verbs } from "../src/chrome/app_verbs.ts";
import { key_position, run_pane_key } from "../src/chrome/pane_focus.ts";
import { START_PAGE_PATH } from "../src/shared/protocol.ts";
import type { Pane } from "../src/shared/protocol.ts";
import { stub_platform } from "./chrome_stubs.ts";

/** A main window with one mail tab. `focus` names the pane whose element holds the focus, and each pane's `focus()` moves it there. */
function mail_window({ folder_pane = true, message_pane = true, shows_message = true, summary = false, start_page = false, page_hidden = false, boxes = {} as Record<string, [number, number, number, number]> } = {}) {
    let focus: Pane | "header" = "threads";
    let focused_element = "";
    const focusable = (pane: Pane) => ({ focus: () => void (focus = pane) });
    const node_of = (pane: Pane | "header") => ({ folders: { id: "folderTree" }, threads: { localName: "tbody" }, header: { localName: "button" }, message: start_page ? { id: "webBrowser", currentURI: { spec: `moz-extension://abc/${START_PAGE_PATH}` } } : { id: "messageBrowser" } })[pane];
    const message_body = { focus: () => void ((focus = "message"), (focused_element = "body")) };
    const about_3pane = {
        folderTree: focusable("folders"),
        threadTree: { table: { body: focusable("threads") } },
        webBrowser: { focus: () => void ((focus = "message"), (focused_element = "webBrowser")), id: "webBrowser", hidden: page_hidden, currentURI: { spec: start_page ? `moz-extension://abc/${START_PAGE_PATH}` : "about:blank" } },
        // A thread summary hides `messageBrowser` and leaves the message it showed last.
        messageBrowser: { hidden: summary, contentWindow: { gMessage: shows_message ? { messageKey: 1 } : null, getMessagePaneBrowser: () => message_body } },
        paneLayout: { folderPaneVisible: folder_pane, messagePaneVisible: message_pane },
        browsingContext: { topChromeWindow: {} as unknown },
        // Each box is [left, top, right, bottom], read through `getElementById` as the verb reads the pane boxes.
        document: { getElementById: (id: string) => (boxes[id] ? { getBoundingClientRect: () => ({ left: boxes[id]![0], top: boxes[id]![1], right: boxes[id]![2], bottom: boxes[id]![3] }) } : null) },
    };
    const document = {
        get activeElement() {
            return { localName: "browser", contentDocument: { activeElement: node_of(focus) } };
        },
        getElementById: () => ({ currentTabInfo: { mode: { name: "mail3PaneTab" }, chromeBrowser: { contentWindow: about_3pane } } }),
        hasFocus: () => true,
    };
    about_3pane.browsingContext.topChromeWindow = { document };
    return { window: { document, addEventListener() {}, removeEventListener() {} }, focused: () => focus, focused_node: () => focused_element, set_focus: (pane: Pane | "header") => void (focus = pane) };
}

function verbs(window: unknown) {
    const platform = stub_platform([window]);
    const app = app_verbs({ extension: { windowManager: { getWrapper: () => ({ id: 1 }) }, messageManager: { convert: () => null } } });
    return { focus: (pane: Pane | "left" | "right" | "up" | "down") => app.paneFocus({ windowId: 1, pane }), restore: platform.restore };
}

test("pane focus by name moves the focus there and answers true", async () => {
    const mail = mail_window();
    const { focus, restore } = verbs(mail.window);
    for (const pane of ["folders", "message", "threads"] as const) {
        assert.equal(await focus(pane), true, pane);
        assert.equal(mail.focused(), pane);
    }
    restore();
});

test("left and right step one pane and stop at the ends", async () => {
    const mail = mail_window();
    const { focus, restore } = verbs(mail.window);
    const steps: [Pane, "left" | "right", Pane, boolean][] = [
        ["threads", "left", "folders", true],
        ["folders", "left", "folders", false],
        ["folders", "right", "threads", true],
        ["threads", "right", "message", true],
        ["message", "right", "message", false],
        ["message", "left", "threads", true],
    ];
    for (const [from, side, to, moved] of steps) {
        mail.set_focus(from);
        assert.equal(await focus(side), moved, `${side} from ${from}`);
        assert.equal(mail.focused(), to, `${side} from ${from}`);
    }
    restore();
});

test("focus on something else in the mail tab counts as the thread list", async () => {
    const mail = mail_window();
    const { focus, restore } = verbs(mail.window);
    mail.set_focus("header");
    assert.equal(await focus("left"), true);
    assert.equal(mail.focused(), "folders");
    restore();
});

test("a hidden folder pane takes no focus, by name or from the thread list", async () => {
    const mail = mail_window({ folder_pane: false });
    const { focus, restore } = verbs(mail.window);
    assert.equal(await focus("folders"), false);
    assert.equal(await focus("left"), false);
    assert.equal(mail.focused(), "threads");
    restore();
});

test("a hidden message pane, one that shows no message and one that shows a thread summary take no focus", async () => {
    for (const options of [{ message_pane: false }, { shows_message: false }, { summary: true }]) {
        const mail = mail_window(options);
        const { focus, restore } = verbs(mail.window);
        assert.equal(await focus("message"), false, JSON.stringify(options));
        assert.equal(await focus("right"), false, JSON.stringify(options));
        assert.equal(mail.focused(), "threads", JSON.stringify(options));
        restore();
    }
});

test("the start page counts as the message pane: right and focus message reach it, left leaves it", async () => {
    const mail = mail_window({ shows_message: false, start_page: true });
    const { focus, restore } = verbs(mail.window);
    assert.equal(await focus("right"), true);
    assert.equal(mail.focused(), "message");
    mail.set_focus("threads");
    assert.equal(await focus("message"), true);
    assert.equal(mail.focused(), "message");
    assert.equal(await focus("right"), false);
    assert.equal(await focus("left"), true);
    assert.equal(mail.focused(), "threads");
    restore();
});

test("a message behind the start page is not the target: the page takes the focus", async () => {
    const mail = mail_window({ shows_message: true, start_page: true });
    const { focus, restore } = verbs(mail.window);
    assert.equal(await focus("message"), true);
    assert.equal(mail.focused(), "message");
    assert.equal(mail.focused_node(), "webBrowser");
    restore();
});

test("a start page that Thunderbird has hidden is not pane 2: the message body takes the focus", async () => {
    const mail = mail_window({ shows_message: true, start_page: true, page_hidden: true });
    const { focus, restore } = verbs(mail.window);
    assert.equal(await focus("message"), true);
    assert.equal(mail.focused_node(), "body");
    restore();
});

// The six layouts of Betterbird, as boxes in a 1000 by 800 window with 4 px splitters. Each row gives the pane that `down` and `up` reach from each pane, or null where the focus stays.
const LAYOUTS: Record<string, { boxes: Record<string, [number, number, number, number]>; down: Record<Pane, Pane | null>; up: Record<Pane, Pane | null> }> = {
    classic: { boxes: { folderPane: [0, 0, 200, 800], threadPane: [204, 0, 1000, 400], messagePane: [204, 404, 1000, 800] }, down: { folders: null, threads: "message", message: null }, up: { folders: null, threads: null, message: "threads" } },
    vertical: { boxes: { folderPane: [0, 0, 200, 800], threadPane: [204, 0, 600, 800], messagePane: [604, 0, 1000, 800] }, down: { folders: null, threads: null, message: null }, up: { folders: null, threads: null, message: null } },
    widethread: { boxes: { folderPane: [0, 404, 200, 800], threadPane: [0, 0, 1000, 400], messagePane: [204, 404, 1000, 800] }, down: { folders: null, threads: "message", message: null }, up: { folders: "threads", threads: null, message: "threads" } },
    stacked: { boxes: { folderPane: [0, 0, 300, 400], threadPane: [0, 404, 1000, 600], messagePane: [0, 604, 1000, 800] }, down: { folders: "threads", threads: "message", message: null }, up: { folders: null, threads: "folders", message: "threads" } },
    horizontal: { boxes: { folderPane: [0, 0, 200, 800], threadPane: [204, 0, 1000, 300], messagePane: [204, 304, 1000, 800] }, down: { folders: null, threads: "message", message: null }, up: { folders: null, threads: null, message: "threads" } },
};

test("up and down go by the boxes on screen in each layout, and stay where nothing lies beyond", async () => {
    for (const [name, layout] of Object.entries(LAYOUTS)) {
        for (const [direction, targets] of [["down", layout.down], ["up", layout.up]] as const) {
            for (const from of ["folders", "threads", "message"] as const) {
                const mail = mail_window({ boxes: layout.boxes });
                const { focus, restore } = verbs(mail.window);
                mail.set_focus(from);
                const to = targets[from];
                assert.equal(await focus(direction), to !== null, `${name} ${direction} from ${from}`);
                assert.equal(mail.focused(), to ?? from, `${name} ${direction} from ${from}`);
                restore();
            }
        }
    }
});

test("a hidden message pane is not below the thread list", async () => {
    for (const options of [{ boxes: LAYOUTS["classic"]!.boxes, message_pane: false }, { boxes: LAYOUTS["classic"]!.boxes, shows_message: false }]) {
        const mail = mail_window(options);
        const { focus, restore } = verbs(mail.window);
        assert.equal(await focus("down"), false, JSON.stringify(options));
        assert.equal(mail.focused(), "threads");
        restore();
    }
});

test("when two panes lie below, the nearer wins, and the longer overlap wins a tie", async () => {
    // The folder pane starts 100 px lower than the message pane, so the message pane is nearer.
    let mail = mail_window({ boxes: { threadPane: [0, 0, 1000, 300], folderPane: [0, 400, 500, 800], messagePane: [0, 304, 1000, 400] } });
    let verb = verbs(mail.window);
    await verb.focus("down");
    assert.equal(mail.focused(), "message");
    verb.restore();
    // Both start one splitter below the thread list: the message pane overlaps 600 px, the folder pane 400.
    mail = mail_window({ boxes: { threadPane: [0, 0, 1000, 300], folderPane: [0, 304, 400, 800], messagePane: [400, 304, 1000, 800] } });
    verb = verbs(mail.window);
    await verb.focus("down");
    assert.equal(mail.focused(), "message");
    verb.restore();
});

test("a pane that starts inside the splitter slack of the focused pane's edge counts as below, and one past it does not", async () => {
    // The thread list ends at y 400. The message pane starts at y 396 (4 px inside), 394 (6 px inside) and 393 (7 px inside).
    for (const [top, below] of [[396, true], [394, true], [393, false]] as const) {
        const mail = mail_window({ boxes: { folderPane: [0, 0, 200, 800], threadPane: [204, 0, 1000, 400], messagePane: [204, top, 1000, 800] } });
        const { focus, restore } = verbs(mail.window);
        assert.equal(await focus("down"), below, `message pane top ${top}`);
        restore();
    }
});

test("two panes below tie within the slack, and the nearer one wins past it", async () => {
    // The message pane is the nearer, with the shorter overlap (400 px against 600 px). Its top is 5 px above the folder pane's: a tie, so the folder pane wins on overlap. At 6 px the message pane wins on distance.
    for (const [folder_top, expected] of [[309, "folders"], [310, "message"]] as const) {
        const mail = mail_window({ boxes: { threadPane: [0, 0, 1000, 300], messagePane: [600, 304, 1000, 800], folderPane: [0, folder_top, 600, 800] } });
        const { focus, restore } = verbs(mail.window);
        await focus("down");
        assert.equal(mail.focused(), expected, `folder pane top ${folder_top}`);
        restore();
    }
});

test("a key's pane command moves the focus before it returns, and each id names its direction", () => {
    const mail = mail_window();
    const steps: [string, object | undefined, Pane][] = [
        ["pane.focus", { pane: "folders" }, "folders"],
        ["pane.right", undefined, "threads"],
        ["pane.focus", { pane: "message" }, "message"],
        ["pane.left", {}, "threads"],
    ];
    for (const [id, args, pane] of steps) {
        assert.equal(run_pane_key(mail.window as never, id, args), true, id);
        assert.equal(mail.focused(), pane, id);
    }
});

test("a key's pane command with no pane to take the focus answers false, and one with nothing to try answers null", () => {
    const hidden = mail_window({ folder_pane: false, shows_message: false });
    for (const [id, args] of [["pane.focus", { pane: "folders" }], ["pane.focus", { pane: "message" }], ["pane.left", {}], ["pane.right", {}]] as const) assert.equal(run_pane_key(hidden.window as never, id, args), false, id);
    for (const id of ["pane.resize", "pane.toggle", "folder.open", "msg.archive"]) assert.equal(run_pane_key(hidden.window as never, id, { pane: "threads" }), null, id);
    assert.equal(hidden.focused(), "threads");
    const other_tab = { document: { getElementById: () => ({ currentTabInfo: { mode: { name: "mailMessageTab" } } }) } };
    const message_window = { document: { getElementById: () => null } };
    for (const window of [other_tab, message_window]) assert.equal(run_pane_key(window as never, "pane.focus", { pane: "threads" }), null);
});

test("a key's pane command with invalid args moves nothing and answers null, so the background's check reports it", () => {
    const mail = mail_window();
    const window = mail.window as never;
    for (const [id, args] of [["pane.focus", { pane: "left" }], ["pane.focus", {}], ["pane.focus", undefined], ["pane.focus", { pane: "folders", extra: 1 }], ["pane.left", { pane: "folders" }]] as const) {
        assert.equal(run_pane_key(window, id, args as object), null, `${id} ${JSON.stringify(args)}`);
        assert.equal(check_args(registry.get(id)!, args).ok, false, `${id} ${JSON.stringify(args)}`);
    }
    assert.equal(mail.focused(), "threads");
});

test("a key's position is the focused pane and the id of the shown folder, empty with none, and nothing outside the mail tab", () => {
    const extension = { folderManager: { convert: (folder: { id: string } | null | undefined) => folder ?? null } } as never;
    const mail = mail_window();
    for (const [index, pane] of (["folders", "threads", "message"] as const).entries()) {
        mail.set_focus(pane);
        assert.deepEqual(key_position(mail.window as never, extension), { keyPane: index, keyFolderId: "" });
    }
    const about_3pane = mail.window.document.getElementById().currentTabInfo.chromeBrowser.contentWindow;
    Object.assign(about_3pane, { gFolder: { id: "unified://Inbox" } });
    assert.deepEqual(key_position(mail.window as never, extension), { keyPane: 2, keyFolderId: "unified://Inbox" });
    const throwing = { folderManager: { convert: () => { throw new Error("no account"); } } } as never;
    assert.deepEqual(key_position(mail.window as never, throwing), { keyPane: 2 }, "a folder with no account does not break the key");
    for (const tab of [{ currentTabInfo: { mode: { name: "mailMessageTab" }, chromeBrowser: { contentWindow: about_3pane } } }, null]) assert.deepEqual(key_position({ document: { ...mail.window.document, getElementById: () => tab } } as never, extension), {});
});
