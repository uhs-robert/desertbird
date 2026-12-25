// Vim editing in the Subject and To fields of a compose window. `field_vim` leaves `vim_on_escape` off: Escape enters the compose normal mode and Alt+N starts vim. `field_vim_escape` turns it on: Escape from typing starts vim. `field_vim` also undoes and redoes in the body of new plain text messages. The subject and the pills of the To field are read back through `getComposeDetails`.

import { sleep, compose_opens, compose_tab, mail_window_ready, selects_inbox_s2 } from "../predicates.mjs";

export const areas = ["compose", "mode_label"];

const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const ESCAPE = ["-k", "Escape"];
// The mode label of the compose window, as the compose editor pieces read it.
const LABEL_REGION = "980,696 90x22";
const BLANK_REGION = "600,696 90x22";
// The left of the status bar of the compose window, where its status text shows.
const STATUS_REGION = "214,696 360x22";

// The reply is ready once it has a subject, a format and the quoted text. These kinds have no signature.
const reply_is_ready = (tab) => Boolean(tab.subject) && tab.is_plain !== null && (tab.body ?? "").includes("Body of inbox-s2.");

async function open_reply(instance, ctx) {
  const { wait_for_state, key_and_state, hud_pixels, wait_pixels, app } = ctx;
  await wait_for_state(instance, mail_window_ready);
  await instance.press(["-k", "F6"]);
  await instance.ask("select:inbox-s2@fixture.invalid", 30000);
  await wait_for_state(instance, selects_inbox_s2);
  const state = await key_and_state(instance, ["r"], compose_opens(reply_is_ready));
  const blank = await hud_pixels(instance, `${app}_field_vim_blank`, BLANK_REGION);
  const label = await wait_pixels(instance, "the compose window to draw its mode label", `${app}_field_vim_label`, LABEL_REGION, (hash) => hash !== blank, { timeout_ms: 10000 });
  return { state, insert_label: label };
}

// Types in the focused field the way a person does, then checks the field through the compose details.
async function run_field_vim(instance, ctx, { escape }) {
  const { app, kind, check, report, wait_for_state, wait_pixels, close_compose } = ctx;
  // The contacts give the address popup something to show for "ali".
  await instance.ask("make_contacts");
  const { insert_label } = await open_reply(instance, ctx);
  const subject_now = async () => compose_tab(await instance.ask("state"))?.subject ?? null;
  const subject_becomes = async (what, expected) => {
    const state = await wait_for_state(instance, { what: `the subject to be ${what}`, until: (current) => compose_tab(current)?.subject === expected, timeout_ms: 5000, soft: true });
    return compose_tab(state)?.subject ?? null;
  };
  const label_pixels = (name) => wait_pixels(instance, `the label to hold (${name})`, `${app}_field_vim_${name}`, LABEL_REGION, () => true, { timeout_ms: 2000 });
  const press_all = async (keys) => {
    for (const key of keys) await instance.press([key]);
    await sleep(300);
  };
  const jump = async (letter) => {
    await instance.press(["g"]);
    await instance.press([letter]);
    await sleep(700);
  };
  // The body starts in insert mode. Escape gives the compose normal mode, where `g s` jumps to the subject and enters insert mode.
  await instance.press(ESCAPE);
  await sleep(500);
  await jump("s");
  const before = await subject_now();
  check(app, kind, "the reply has a subject that starts with Re: ", typeof before === "string" && before.startsWith("Re: "), `subject ${JSON.stringify(before)}`);
  const typing_label = await label_pixels("typing");
  check(app, kind, "g s enters insert mode, so the label is the typing one", typing_label === insert_label);

  // Escape from typing in the subject.
  await instance.press(ESCAPE);
  await sleep(500);
  const after_escape = await label_pixels("after_escape");
  check(app, kind, "Escape from typing in the subject changes the label", after_escape !== typing_label);
  await instance.press(["x"]);
  const after_x = await subject_becomes("changed or unchanged after x", escape ? before.slice(0, -1) : before);
  if (escape) {
    check(app, kind, "with vim_on_escape on, Escape in the subject starts vim: x deletes a character", typeof after_x === "string" && after_x.length === before.length - 1, `subject ${JSON.stringify(after_x)}`);
    await press_all(["u"]);
    check(app, kind, "u after x restores the subject", (await subject_becomes("restored", before)) === before);
    report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_vim_normal`), name: "vim_normal", line: "compose window in vim normal mode in the subject, the label reads VIM [N]" });
    // The second Escape leaves vim for the compose normal mode, where x is held back.
    await instance.press(ESCAPE);
    await sleep(500);
    await instance.press(["x"]);
    await sleep(500);
    check(app, kind, "a second Escape leaves vim: x then changes nothing", (await subject_now()) === before);
    await instance.press(ALT_N);
    await sleep(500);
  } else {
    check(app, kind, "with vim_on_escape off, Escape in the subject is the compose normal mode: x changes nothing", after_x === before, `subject ${JSON.stringify(after_x)}`);
    await instance.press(ALT_N);
    await sleep(500);
    const vim_label = await label_pixels("vim");
    check(app, kind, "Alt+N starts vim: the label changes again", vim_label !== after_escape);
    report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_vim_normal`), name: "vim_normal", line: "compose window in vim normal mode in the subject, the label reads VIM [N]" });
  }

  // A command that cannot run says why in the status bar of the window: u with nothing to undo. The text goes away after a few seconds.
  const status_before = await wait_pixels(instance, "the status text to be blank", `${app}_field_vim_status_blank`, STATUS_REGION, () => true, { timeout_ms: 2000 });
  await instance.press(["u"]);
  const status_shown = await wait_pixels(instance, "the status text to show why u did nothing", `${app}_field_vim_status_shown`, STATUS_REGION, (hash) => hash !== status_before, { timeout_ms: 3000 });
  check(app, kind, "u with nothing to undo shows its reason in the status bar", status_shown !== status_before);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_status_text`), name: "status_text", line: "compose window after u with nothing to undo, the status bar names the reason" });
  const status_gone = await wait_pixels(instance, "the status text to clear itself", `${app}_field_vim_status_gone`, STATUS_REGION, (hash) => hash === status_before, { timeout_ms: 8000 });
  check(app, kind, "the status text clears itself", status_gone === status_before);

  // In vim: gg then dw, then u.
  await press_all(["g", "g", "d", "w"]);
  // Vim's first word of "Re: Single 2" is "Re", since the colon is punctuation.
  const without_first_word = before.replace(/^\w+/, "");
  check(app, kind, "gg then dw deletes the first word (Re) of the subject", (await subject_becomes("without its first word", without_first_word)) === without_first_word);
  await press_all(["u"]);
  check(app, kind, "u restores the subject", (await subject_becomes("restored", before)) === before);

  // e and s are vim's while vim is on: e moves to the end of the first word and s deletes the letter there (and starts vim's typing, which Escape ends).
  await press_all(["g", "g", "e", "s"]);
  const without_colon = `${before.slice(0, 1)}${before.slice(2)}`;
  check(app, kind, "e and s go to vim: s deletes the last letter of Re that e moved to", (await subject_becomes("without the colon", without_colon)) === without_colon);
  await instance.press(ESCAPE);
  await sleep(300);
  await press_all(["u"]);
  check(app, kind, "Escape ends vim's typing and u restores the subject", (await subject_becomes("restored", before)) === before);

  // , is vim's reverse find, though the compose keys bind it as a prefix: f e finds the e of Re, ; goes on to the e of Single, and , comes back, so x deletes the e of Re.
  await press_all(["0", "f", "e", ";", ",", "x"]);
  check(app, kind, "f e ; , then x: the comma is the reverse find, and x deletes the e of Re", (await subject_becomes("without the e of Re", without_colon)) === without_colon);
  await press_all(["u"]);
  check(app, kind, "u restores the subject after the reverse find", (await subject_becomes("restored", before)) === before);

  // An arrow key moves the caret as l does: 0, Right, x deletes the e of Re.
  await press_all(["0"]);
  await instance.press(["-k", "Right"]);
  await press_all(["x"]);
  check(app, kind, "Right moves the caret in vim normal mode: 0 Right x deletes the e of Re", (await subject_becomes("without the e of Re", without_colon)) === without_colon);
  await press_all(["u"]);
  check(app, kind, "u restores the subject after the arrow key", (await subject_becomes("restored", before)) === before);

  // g c still jumps to Cc: it leaves vim for insert mode in that field, so the first letters type there and never reach the subject.
  await jump("c");
  await instance.press(["c@e2e.invalid"]);
  await sleep(500);
  check(app, kind, "g c jumps to the Cc field and typing goes there, not to the subject", (await subject_now()) === before);
  await instance.press(["-k", "Return"]);
  await sleep(500);
  const cc = compose_tab(await instance.ask("state"))?.cc ?? [];
  check(app, kind, "the typed address became a Cc pill", JSON.stringify(cc).includes("c@e2e.invalid"), `cc ${JSON.stringify(cc)}`);

  // The To field: type an address, start vim, delete a letter, undo it and delete it again, then make the pill.
  await instance.press(ESCAPE);
  await sleep(300);
  await jump("t");
  await instance.press(["aa@e2e.invalid"]);
  await sleep(500);
  if (escape) await instance.press(ESCAPE);
  else {
    await instance.press(ESCAPE);
    await sleep(300);
    await instance.press(ALT_N);
  }
  await sleep(500);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_to_vim`), name: "to_vim", line: "To field in vim normal mode with the typed address" });
  // x deletes the first letter, u brings it back and the second x deletes it again, so the pill below shows that both ran.
  await press_all(["0", "x"]);
  await press_all(["u"]);
  await press_all(["x"]);
  // Leaving vim: Escape to the compose normal mode, `i` to type, Enter makes the pill from what the field now holds.
  await instance.press(ESCAPE);
  await sleep(300);
  await instance.press(["i"]);
  await instance.press(["-k", "Return"]);
  await sleep(700);
  const to = compose_tab(await instance.ask("state"))?.to ?? [];
  check(app, kind, "in the To field, 0 x u x leaves the address without its first letter", JSON.stringify(to).includes("a@e2e.invalid") && !JSON.stringify(to).includes("aa@e2e.invalid"), `to ${JSON.stringify(to)}`);
  check(app, kind, "no pill came out of the keys vim held back", (compose_tab(await instance.ask("state"))?.subject ?? null) === before);
  // The address popup open under a field while vim edits it: Alt+N from typing, 0 x on "ali" (the popup is showing its contacts), then A and the rest of an address that no contact matches.
  await instance.press(ESCAPE);
  await sleep(300);
  await jump("b");
  await instance.press(["ali"]);
  await sleep(2000);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_popup_open`), name: "popup_open", line: "the address popup open under Bcc before vim starts" });
  await instance.press(ALT_N);
  await sleep(500);
  await press_all(["0", "x"]);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_popup_vim`), name: "popup_vim", line: "Bcc after vim deleted the first letter with the popup open" });
  await press_all(["A"]);
  await instance.press(["ce@fixture.invalid"]);
  await instance.press(["-k", "Return"]);
  await sleep(700);
  const bcc = compose_tab(await instance.ask("state"))?.bcc ?? [];
  check(app, kind, "vim on an address with the popup open: x took the first letter of the autofilled name, and Enter made the pill of what the field held", JSON.stringify(bcc).includes("lice Fixture") && !JSON.stringify(bcc).includes("Alice Fixture"), `bcc ${JSON.stringify(bcc)}`);

  // From VIM [I] in the subject Tab leads to the body, where every key types: a q, a g S and a ? are text there and never compose commands.
  await instance.press(ESCAPE);
  await sleep(300);
  await jump("s");
  if (!escape) {
    await instance.press(ESCAPE);
    await sleep(300);
    await instance.press(ALT_N);
  } else {
    await instance.press(ESCAPE);
  }
  await sleep(300);
  await press_all(["i"]);
  await label_pixels("vim_typing");
  await instance.press(["-k", "Tab"]);
  await sleep(700);
  await instance.press(["-k", "Tab"]);
  await sleep(700);
  await instance.press(["see q gS e s ?"]);
  const body_state = await wait_for_state(instance, { what: "the body to hold the typed text", until: (current) => (compose_tab(current)?.body ?? "").includes("see q gS e s ?"), timeout_ms: 5000, soft: true });
  check(app, kind, "after Tab from VIM [I] the body types: q, g S, e, s and ? are text, not commands", (compose_tab(body_state)?.body ?? "").includes("see q gS e s ?"), `body ${JSON.stringify((compose_tab(body_state)?.body ?? "").slice(0, 80))} subject ${JSON.stringify(compose_tab(body_state)?.subject)}`);
  report.shots.push({ app, kind, path: await instance.shot(`${app}_${kind}_body_typing`), name: "body_typing", line: "compose window after Tab from VIM [I] in the subject and typing in the body" });
  await close_compose(instance);
  if (!escape) await run_new_message_undo(instance, ctx);
  check(app, kind, "the app survived", instance.exited() === null);
}

export const BODY_TEXT = "Order";
const CTRL_KEY = (key) => ["-M", "ctrl", key, "-m", "ctrl"];

// What the checks in a new plain text message share. The profile has no signature, so the undo history of the message starts with a step of Thunderbird's own setup.
export function new_message_helpers(instance, ctx) {
  const { app, kind, check, wait_for_state, key_and_state } = ctx;
  // A new message has no subject, which `compose_tab` asks for.
  const new_tab = (state) => state.windows.find((window) => window.type === "messageCompose")?.tabs[0];
  const text_of = (state) => (new_tab(state)?.body ?? "").trim();
  const becomes = async (text) => text_of(await wait_for_state(instance, { what: `the new message to hold ${JSON.stringify(text)}`, until: (state) => text_of(state) === text, timeout_ms: 5000, soft: true }));
  const press_all = async (keys) => {
    for (const key of keys) await instance.press(Array.isArray(key) ? key : [key]);
    await sleep(500);
  };
  const open_with_text = async () => {
    await wait_for_state(instance, mail_window_ready);
    const opened = await key_and_state(instance, ["c"], compose_opens((tab) => tab.is_plain === true && !tab.subject));
    check(app, kind, "c opens an empty plain text message", new_tab(opened)?.is_plain === true && text_of(opened) === "", JSON.stringify(new_tab(opened)?.body));
    await sleep(1000);
    // The focus starts in To. Escape and g m lead to the body and to typing.
    await press_all([ESCAPE, "g", "m"]);
    await press_all([...BODY_TEXT]);
    check(app, kind, "the typed text is in the body of the new message", (await becomes(BODY_TEXT)) === BODY_TEXT);
  };
  return { becomes, press_all, open_with_text };
}

// Each case opens a window of its own, because an undo that lost the text leaves nothing for the next.
async function run_new_message_undo(instance, ctx) {
  const { app, kind, check, close_compose } = ctx;
  const { becomes, press_all, open_with_text } = new_message_helpers(instance, ctx);
  await open_with_text();
  await press_all([ALT_N, "A", "space", "x", "y", ESCAPE].map((key) => (key === "space" ? ["-k", "space"] : key)));
  const changed = `${BODY_TEXT} xy`;
  check(app, kind, "A in vim adds to the typed line", (await becomes(changed)) === changed);
  // Each undo is seen before its redo, so keys that do nothing fail here.
  const is_undone = async (what) => {
    const left = await becomes("");
    check(app, kind, `${what} takes the text out of the new message`, left === "", `body ${JSON.stringify(left)}`);
  };
  await press_all(["u"]);
  await is_undone("u after A");
  await press_all([CTRL_KEY("r")]);
  const redone = await becomes(changed);
  check(app, kind, "u after A in a new message, then Ctrl+R: the text is back", redone === changed, `body ${JSON.stringify(redone)}`);
  await press_all(["u", "u", "u", "u"]);
  await is_undone("four u");
  await press_all([CTRL_KEY("r")]);
  const after_many = await becomes(changed);
  check(app, kind, "four u down to the empty message, then Ctrl+R: the text is back", after_many === changed, `body ${JSON.stringify(after_many)}`);
  await close_compose(instance);

  await open_with_text();
  await press_all([CTRL_KEY("z"), CTRL_KEY("z"), CTRL_KEY("z")]);
  await is_undone("three Ctrl+Z without vim");
  await press_all([CTRL_KEY("y")]);
  const native = await becomes(BODY_TEXT);
  check(app, kind, "three Ctrl+Z without vim, then Ctrl+Y: the text is back", native === BODY_TEXT, `body ${JSON.stringify(native)}`);
  await close_compose(instance);
}

const FAST_KEY_MS = 10;
const FAST_TRIES = 3;
const FAST_START = "hello world";
const FAST_CASES = [
  { keys: "xxxx", wanted: "o world" },
  { keys: "Rabcdef", wanted: "abcdefworld" },
  { keys: "cwhowdy", wanted: "howdy world" },
];

// Keys faster than an edit. While the clipboard is empty, Thunderbird waits about 55 ms for it in an edit of Subject or To, and the next key arrives in that wait. With text on the clipboard the wait is too short for these checks to fail without the queue of keys.
async function run_fast_keys(instance, ctx) {
  const { app, kind, check, close_compose, wait_for_state } = ctx;
  const fields_now = async () => {
    const reply = await instance.ask("compose_probe", 20000, { verb: "read", args: [] });
    if (reply.error) throw new Error(reply.error);
    return reply.answer;
  };
  const text_becomes = async (field, wanted) => {
    const deadline = Date.now() + 3000;
    let text = (await fields_now())[field].text;
    while (text !== wanted && Date.now() < deadline) {
      await sleep(100);
      text = (await fields_now())[field].text;
    }
    return text;
  };
  const burst = (keys) => instance.press(["-d", String(FAST_KEY_MS), keys]);
  const start_vim = async () => {
    await instance.press(ESCAPE);
    await instance.press(ALT_N);
    await sleep(300);
  };
  const fill = async (field) => {
    for (const key of [["d"], ["d"], ["i"], [FAST_START], ESCAPE, ["0"]]) {
      await instance.press(key);
      await sleep(200);
    }
    return text_becomes(field, FAST_START);
  };
  await wait_for_state(instance, mail_window_ready);
  const opened = await instance.ask("begin_new", 20000, { isPlainText: true });
  if (opened.error) throw new Error(opened.error);
  await sleep(2000);
  instance.clipboard.clear();
  await sleep(500);
  let answer;
  try {
    answer = instance.clipboard.read("text/plain");
  } catch (error) {
    answer = String(error.stderr || error);
  }
  check(app, kind, "the clipboard is empty, so an edit waits for it", /^Nothing is copied/.test(answer), answer.trim());
  for (const [field, letter] of [["subject", "s"], ["to", "t"]]) {
    await instance.press(ESCAPE);
    await instance.press(["g"]);
    await instance.press([letter]);
    await sleep(700);
    await start_vim();
    for (const { keys, wanted } of FAST_CASES) {
      const seen = [];
      for (let n = 0; n < FAST_TRIES; n++) {
        const start = await fill(field);
        if (start !== FAST_START) throw new Error(`${field} holds ${JSON.stringify(start)} before ${keys}`);
        await burst(keys);
        seen.push(await text_becomes(field, wanted));
        await instance.press(ESCAPE);
        await instance.press(ALT_N);
        await sleep(300);
      }
      check(app, kind, `${field}: ${keys} typed fast takes effect once and in order, ${FAST_TRIES} times`, seen.every((text) => text === wanted), JSON.stringify(seen));
    }
    await instance.press(["d"]);
    await instance.press(["d"]);
  }
  // The jump leaves the letters after it to the new field.
  await instance.press(ESCAPE);
  await instance.press(["g"]);
  await instance.press(["s"]);
  await sleep(700);
  await start_vim();
  await fill("subject");
  await burst("xgtann");
  const jumped = { to: await text_becomes("to", "ann"), subject: (await fields_now()).subject.text };
  check(app, kind, "x g t and a name typed fast: x edits the subject and the whole name is in To", jumped.to === "ann" && jumped.subject === FAST_START.slice(1), JSON.stringify(jumped));
  await close_compose(instance);
  check(app, kind, "the app survived", instance.exited() === null);
}

export const pieces = [
  { kind: "field_vim", section: "main", run: (instance, ctx) => run_field_vim(instance, ctx, { escape: false }) },
  { kind: "field_vim", section: "fast_keys", run: run_fast_keys },
  { kind: "field_vim_escape", section: "main", seeds: { desertbird_settings: { vim_on_escape: true } }, run: (instance, ctx) => run_field_vim(instance, ctx, { escape: true }) },
];
