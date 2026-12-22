// `mail save-attachment` through the real DesertFox host and CLI: the saved bytes of each shape of attachment, up to the size limit, and every refusal a real mailbox can show, a restart of the application among them. Skips with a note when the DesertFox CLI does not know the verb.

import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { attachment_files } from "../attachments_fixture.mjs";
import { LONG_PIECE_DEADLINE_S } from "../registry.mjs";
import { mail_window_ready, sleep } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge"];

// The CLI answers an unknown mail verb with "mail takes folders, list, ..." and its usage text, before it talks to the bridge.
const UNKNOWN_MAIL_VERB = /mail takes folders/;
const SHARED = { ...BASE_SETTINGS, bridge_share_folders: true, bridge_share_headers: true, bridge_share_attachments: true, bridge_share_attachment_files: true };
const CHANGED = "the message or attachment changed since it was listed";

// Answers whether session storage holds the random value behind the refs (`REF_SECRET_KEY` of attachment_ref.ts).
const SESSION_SCRIPT = `messenger.runtime.onMessageExternal.addListener((message) => (message?.desertbird_has_ref_secret ? messenger.storage.session.get("bridge_attachment_ref_secret").then((stored) => typeof stored.bridge_attachment_ref_secret === "string") : false));\n`;

const json_of = (answer) => {
  if (answer.status !== 0) throw new Error(`the CLI answered no list: ${answer.out}`);
  return JSON.parse(answer.out.replace(/^<<<UNTRUSTED .*$/m, "").replace(/^<<<END .*$/m, ""));
};

async function run_bridge_attachments(instance, ctx) {
  const { check, note, restart, show_folder, wait_for, wait_for_state, piece_dir } = ctx;
  const app = instance.app;
  const files = attachment_files();
  const kind = "bridge";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) return note(app, kind, "attachments not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
  const { desertfox: desertfox_once, show, refused_with } = bridge_cli(piece_dir);
  // Refusals come back fast enough to pass the host's limit of 10 requests a second. The CLI call blocks, so the wait does too.
  const desertfox = (...words) => {
    let answer = desertfox_once(...words);
    for (let tries = 0; tries < 5 && answer.out.includes("rate limit"); tries++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      answer = desertfox_once(...words);
    }
    return answer;
  };
  // The CLI refuses an unknown verb itself, so this call needs no window.
  if (UNKNOWN_MAIL_VERB.test(desertfox("mail", "save-attachment").out)) return note(app, kind, "attachments not run", "the DesertFox CLI does not know mail save-attachment");

  const tell_settings = (settings) => instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...SHARED, ...settings } } });
  const connect = async (what) => {
    await wait_for_state(instance, mail_window_ready);
    await tell_settings({});
    let connected = desertfox("state");
    for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
      await sleep(500);
      connected = desertfox("state");
    }
    return check(app, kind, `the bridge host connects and answers state ${what}`, connected.status === 0, show(connected));
  };
  if (!(await connect("at the start"))) return;

  const listed_messages = () => {
    const folder = json_of(desertfox("mail", "folders", "--json")).folders.find((each) => each.path === "/Attachments");
    return Object.fromEntries(json_of(desertfox("mail", "list", folder.id, "--json")).messages.map((message) => [message.subject, message.id]));
  };
  const attachments_of = (id) => json_of(desertfox("mail", "attachments", String(id), "--json")).attachments;
  const saved_dir = join(piece_dir, "saved");
  mkdirSync(saved_dir);
  const save = (id, { part, ref }, name) => desertfox("mail", "save-attachment", String(id), part, ref, saved_dir, ...(name ? ["--name", name] : []));
  const files_saved = () => readdirSync(saved_dir).length;

  // Thunderbird reads an mbox with no summary file only when the folder shows.
  await show_folder(instance, "/Attachments");
  const ids = await wait_for(instance, "every message of the Attachments folder", async () => listed_messages(), (found) => Object.keys(found).length === 8, { timeout_ms: 20000, step_ms: 500, show: JSON.stringify });
  const main = attachments_of(ids["att-main"]);
  note(app, kind, "the attachments Thunderbird lists", JSON.stringify(main.map(({ ref: _ref, ...row }) => row)));
  const named = (name) => main.find((row) => row.name.includes(name)) ?? { part: "9.9", ref: "0".repeat(32), missing: name };

  const check_saved = (what, id, row, bytes, name) => {
    const began = Date.now();
    const answer = save(id, row, name);
    const path = join(saved_dir, name);
    const same = existsSync(path) && readFileSync(path).equals(bytes);
    check(app, kind, `${what} is saved with every byte`, answer.status === 0 && same, `${bytes.length} bytes in ${Date.now() - began} ms, ${show(answer)}`);
  };
  check_saved("a PDF over 1 MiB", ids["att-main"], named("price list"), files.big, "big.pdf");
  check_saved("an inline PDF", ids["att-main"], named("inline"), files.inline, "inline.pdf");
  check_saved("a UTF-8 text file", ids["att-main"], named("prices"), files.text, "prices.csv");
  const [whole] = attachments_of(ids["att-whole"]);
  check_saved("a message that is one PDF", ids["att-whole"], whole, files.whole, "whole.pdf");
  const [at_limit] = attachments_of(ids["att-limit"]);
  check_saved("a PDF of exactly 25 MiB", ids["att-limit"], at_limit, files.at_limit, "limit.pdf");

  // The hostile name, saved under the CLI's own neutral name.
  const [hostile] = attachments_of(ids["att-hostile"]);
  check(app, kind, "the hostile name is listed as one plain segment", !/[/\u202e]/.test(hostile.name) && !hostile.name.startsWith("."), JSON.stringify(hostile.name));
  const before_hostile = new Set(readdirSync(saved_dir));
  let answer = save(ids["att-hostile"], hostile);
  const added = readdirSync(saved_dir).filter((name) => !before_hostile.has(name));
  check(app, kind, "the hostile attachment is saved whole under a neutral name", answer.status === 0 && added.length === 1 && /^[A-Za-z0-9._-]+$/.test(added[0]) && !added[0].includes("bashrc") && readFileSync(join(saved_dir, added[0])).equals(files.hostile), `${JSON.stringify(added)}, ${show(answer)}`);

  let count = files_saved();
  const check_refused = (what, given, text) => {
    const before = count;
    count = files_saved();
    check(app, kind, `${what} is refused and saves no file`, refused_with(given, text) && count === before, show(given));
  };
  const [over] = attachments_of(ids["att-over"]);
  check_refused("a PDF one byte over 25 MiB", save(ids["att-over"], over), "larger than 25 MiB");
  const body_part = { part: "1.1", ref: named("price list").ref };
  check(app, kind, "the text of the message is not in the list", main.every((row) => row.part !== body_part.part), JSON.stringify(main.map((row) => row.part)));
  check_refused("the text of the message asked for as an attachment", save(ids["att-main"], body_part), "no such attachment");
  check_refused("a deleted attachment", save(ids["att-main"], named("old.pdf")), "the attachment was deleted from the message");
  check_refused("a detached attachment", save(ids["att-main"], named("detached.pdf")), "the attachment was detached");
  check_refused("an attached message", save(ids["att-main"], main.find((row) => row.content_type.startsWith("message/")) ?? named("inner")), "the attachment is a whole message");
  check_refused("a ref of another attachment", save(ids["att-main"], { part: named("price list").part, ref: named("inline").ref }), CHANGED);
  check_refused("an encrypted message", save(ids["att-encrypted"], { part: "1.2", ref: "0".repeat(32) }), "the message is encrypted");
  // The check without decryption takes this message for a plain one. Thunderbird then finds the PGP message, has no key for it and fails, so neither read gives anything. With the key only the check with decryption refuses the file, which the unit tests cover.
  answer = desertfox("mail", "attachments", String(ids["att-late-pgp"]));
  check(app, kind, "a text file with a PGP message further down is not listed without the key", answer.status !== 0 && !answer.out.includes("notes.txt"), show(answer));
  check_refused("a text file with a PGP message further down", save(ids["att-late-pgp"], { part: "1.2", ref: "0".repeat(32) }), "no such message");
  answer = desertfox("mail", "attachments", String(ids["att-encrypted"]));
  check(app, kind, "the attachments of an encrypted message are not listed", refused_with(answer, "the message is encrypted"), show(answer));

  await tell_settings({ bridge_share_attachment_files: false });
  check_refused("a file with bridge_share_attachment_files off", save(ids["att-main"], named("price list")), "attachment file sharing is off");
  check(app, kind, "the list still answers with bridge_share_attachment_files off", attachments_of(ids["att-main"]).length === main.length);
  await tell_settings({ bridge_share_attachments: false });
  check_refused("a file with bridge_share_attachments off", save(ids["att-main"], named("price list")), "attachment file sharing is off");
  await tell_settings({});

  const [moved] = attachments_of(ids["att-moved"]);
  await instance.ask("select:att-moved@fixture.invalid", 30000);
  await instance.ask("api_archive", 30000);
  check_refused("the old id of a moved message", save(ids["att-moved"], moved), "no such message");

  const has_ref_secret = async () => (await instance.ask("tell_desertbird", 20000, { message: { desertbird_has_ref_secret: true } })).answer;
  const secret_before = await has_ref_secret();
  await restart(instance, app, kind, "attachment refs");
  if (!(await connect("after the restart"))) return;
  // Read before the first list of the new run makes another value. The ref covers the message id too, so a new ref alone does not prove that the old value is gone.
  const secret_after = await has_ref_secret();
  check(app, kind, "session storage loses the random value of the refs with the application", secret_before === true && secret_after === false, `${secret_before} before the restart, ${secret_after} after it`);
  const new_ids = listed_messages();
  const [new_row] = attachments_of(new_ids["att-main"]).filter((row) => row.part === named("price list").part);
  note(app, kind, "the id of one message before and after the restart", `${ids["att-main"]} and ${new_ids["att-main"]}`);
  check(app, kind, "a restart gives the same attachment another ref", /^[0-9a-f]{32}$/.test(new_row.ref) && new_row.ref !== named("price list").ref);
  check_refused("a ref from before the restart", save(new_ids["att-main"], { part: new_row.part, ref: named("price list").ref }), CHANGED);
  check_saved("the attachment listed again", new_ids["att-main"], new_row, files.big, "again.pdf");
  check(app, kind, "the app survived", instance.exited() === null);
}

export const piece = {
  kind: "bridge",
  section: "attachments",
  profile_kind: "bridge_attachments",
  deadline_s: LONG_PIECE_DEADLINE_S,
  seeds: { desertbird_settings: SHARED },
  extra_script: SETTINGS_SCRIPT + SESSION_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  run: (instance, ctx) => run_bridge_attachments(instance, ctx),
};
