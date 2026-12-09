import assert from "node:assert/strict";
import { test } from "node:test";
import type { FocusNode } from "../src/chrome/focus.ts";
import { situation_of } from "../src/chrome/readable_focus.ts";
import type { FrontTab } from "../src/chrome/readable_focus.ts";

const READABLE_TAB: FrontTab = { mode: "calendar", browser_is_remote: false };
const REMOTE_TAB: FrontTab = { mode: "contentTab", browser_is_remote: true };
const event = (target: FocusNode = { localName: "body" }) => ({ target });

function document_with(active: FocusNode | null, popup_state?: string) {
    return { activeElement: active, querySelectorAll: () => (popup_state ? [{ state: popup_state }] : []) };
}

test("the mail tab and no tab at all pass", () => {
    assert.equal(situation_of(document_with(null), { mode: "mail3PaneTab", browser_is_remote: false }, event()), "pass");
    assert.equal(situation_of(document_with(null), null, event()), "pass");
});

test("a chrome tab with the focus on a button, or on nothing, is a page", () => {
    assert.equal(situation_of(document_with({ localName: "button" }), READABLE_TAB, event()), "page");
    assert.equal(situation_of(document_with(null), READABLE_TAB, event()), "page");
});

test("a parent-process page the walk can enter is a page, also in a tab with a browser", () => {
    const inner = { localName: "a" };
    const browser = { localName: "browser", contentDocument: { activeElement: inner } };
    assert.equal(situation_of(document_with(browser), { mode: "contentTab", browser_is_remote: false }, event()), "page");
});

test("a text field, wherever the event or the focus names it, is a field", () => {
    assert.equal(situation_of(document_with({ localName: "input" }), READABLE_TAB, event()), "field");
    assert.equal(situation_of(document_with(null), READABLE_TAB, event({ localName: "textarea" })), "field");
    const browser = { localName: "browser", contentDocument: { activeElement: { localName: "search-textbox" } } };
    assert.equal(situation_of(document_with(browser), READABLE_TAB, event()), "field");
    assert.equal(situation_of(document_with({ localName: "div", isContentEditable: true }), READABLE_TAB, event()), "field");
});

test("an open menu passes, before any other check", () => {
    assert.equal(situation_of(document_with({ localName: "input" }, "open"), READABLE_TAB, event()), "pass");
    assert.equal(situation_of(document_with({ localName: "button" }, "showing"), READABLE_TAB, event()), "pass");
    assert.equal(situation_of(document_with({ localName: "button" }, "closed"), READABLE_TAB, event()), "page");
});

test("a chain that ends in a browser the walk cannot enter is remote", () => {
    const browser = { localName: "browser", contentDocument: null };
    assert.equal(situation_of(document_with(browser), REMOTE_TAB, event()), "remote");
    assert.equal(situation_of(document_with(browser), { mode: "contentTab", browser_is_remote: false }, event()), "remote");
});

test("nothing focused in a tab whose browser is remote is remote, so j never scrolls a chrome document behind a remote page", () => {
    for (const active of [null, { localName: "body" }, { localName: "tab" }, { localName: "tabs" }]) assert.equal(situation_of(document_with(active), REMOTE_TAB, event()), "remote", String(active?.localName));
});

test("a focused chrome element in a remote tab is the user's own choice and stays a page", () => {
    assert.equal(situation_of(document_with({ localName: "button" }), REMOTE_TAB, event()), "page");
});

test("a remote page whose browser holds the overlay is typing, by its id", () => {
    const overlay = { localName: "browser", id: "desertbird-overlay-browser", contentDocument: null };
    assert.equal(situation_of(document_with(overlay), REMOTE_TAB, event()), "typing");
});

test("a remote page whose browser holds the overlay is no typing target until the overlay's page has loaded", () => {
    const loading = { localName: "browser", id: "desertbird-overlay-loading", contentDocument: null };
    assert.equal(situation_of(document_with(loading), REMOTE_TAB, event()), "remote");
});

test("a message tab is a message with the focus in the header, the body or the tab strip", () => {
    const tab: FrontTab = { mode: "mailMessageTab", browser_is_remote: false };
    assert.equal(situation_of(document_with({ localName: "button" }), tab, event()), "message");
    assert.equal(situation_of(document_with(null), tab, event()), "message");
    const body = { localName: "browser", id: "messagepane", contentDocument: { activeElement: null, documentElement: { hasAttribute: () => false } } };
    assert.equal(situation_of(document_with(body), tab, event()), "message");
});

test("a text field of the mail tab is a field, and the rest of the mail tab passes", () => {
    const mail: FrontTab = { mode: "mail3PaneTab", browser_is_remote: false };
    assert.equal(situation_of(document_with({ localName: "search-textbox" }), mail, event()), "field");
    assert.equal(situation_of(document_with({ localName: "button" }), mail, event()), "pass");
    assert.equal(situation_of(document_with({ localName: "input" }, "open"), mail, event()), "pass", "an open menu comes first");
});

test("the overlay's browser is typing and no field", () => {
    const overlay = { localName: "browser", id: "desertbird-overlay-browser", contentDocument: null };
    assert.equal(situation_of(document_with(overlay), READABLE_TAB, event(overlay)), "typing");
});

const MAIL_TAB: FrontTab = { mode: "mail3PaneTab", browser_is_remote: false };
const ROOT = { hasAttribute: () => false };

// The focus chain of the mail tab's reading pane: about:3pane holds `messageBrowser` (about:message), which holds the header and the `messagepane` browser, whose document is the body.
function reading_pane_document(inner: FocusNode | null) {
    const about_message = { localName: "browser", id: "messageBrowser", contentDocument: { activeElement: inner, documentElement: ROOT } };
    return document_with({ localName: "browser", id: "mail3PaneTabBrowser1", contentDocument: { activeElement: about_message, documentElement: ROOT } });
}

test("the mail tab's reading pane is the pane, with the focus in the body or in the header, and the message tab's chain is a message", () => {
    const body = { localName: "browser", id: "messagepane", contentDocument: { activeElement: null, body: { localName: "body" }, documentElement: ROOT } };
    assert.equal(situation_of(reading_pane_document(body), MAIL_TAB, event()), "pane", "the body");
    assert.equal(situation_of(reading_pane_document({ localName: "button" }), MAIL_TAB, event()), "pane", "the header");
    assert.equal(situation_of(reading_pane_document(body), { mode: "mailMessageTab", browser_is_remote: false }, event()), "message");
});

test("the reading pane's text field is a field, a body of another process is remote, and the thread list, the folder pane and the start page pass", () => {
    assert.equal(situation_of(reading_pane_document({ localName: "input" }), MAIL_TAB, event()), "field");
    assert.equal(situation_of(reading_pane_document({ localName: "browser", id: "messagepane", contentDocument: null }), MAIL_TAB, event()), "remote", "a feed shown as a web page");
    const about_3pane = (inner: FocusNode) => document_with({ localName: "browser", contentDocument: { activeElement: inner, documentElement: ROOT } });
    for (const inner of [{ localName: "tbody" }, { id: "folderTree" }, { localName: "browser", id: "webBrowser", contentDocument: null }]) assert.equal(situation_of(about_3pane(inner), MAIL_TAB, event()), "pass", JSON.stringify(inner));
});

// A mail can set any attribute on its root, the page script's marker among them. Thunderbird's single-key shortcuts would then act on the message.
test("a message body whose root carries the page script's marker stays the pane or a message, while an own page in a page tab is typing", () => {
    const marked = { hasAttribute: (name: string) => name === "data-desertbird-keys" };
    const body = { localName: "browser", id: "messagepane", contentDocument: { activeElement: null, body: { localName: "body" }, documentElement: marked } };
    assert.equal(situation_of(reading_pane_document(body), MAIL_TAB, event()), "pane");
    assert.equal(situation_of(document_with(body), { mode: "mailMessageTab", browser_is_remote: false }, event()), "message");
    const own_page = { localName: "browser", contentDocument: { activeElement: null, documentElement: marked } };
    assert.equal(situation_of(document_with(own_page), { mode: "contentTab", browser_is_remote: false }, event()), "typing");
});
