// What `mail read` and `mail attachments` say about links and pictures and what `linked_document` answers, through the real DesertFox host and CLI, and the proof that saying it loads nothing. The profile lets mail load remote content, and every address of the message points at a server of this piece. The reads must leave that server without one connection, and showing the same message at the end must bring some, so a silent server cannot pass.

import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { pictures } from "../links_fixture.mjs";
import { mail_window_ready, sleep } from "../predicates.mjs";
import { DESERTFOX_HOST } from "../seed.mjs";
import { BASE_SETTINGS, BRIDGE_HOST, DESERTFOX_CLI, SETTINGS_SCRIPT, ask_bridge, bridge_cli, install_bridge_host } from "./_bridge_shared.mjs";

export const areas = ["bridge"];

const SHARED = { ...BASE_SETTINGS, bridge_share_folders: true, bridge_share_headers: true, bridge_share_bodies: true, bridge_share_attachments: true, bridge_share_attachment_files: true };
// Longer than Thunderbird takes to start a load. The CLI calls block this process, and a connection made meanwhile waits in the server's queue until this pause.
const LATE_LOAD_MS = 3000;
const REF = /^[0-9a-f]{32}$/;
const UNKNOWN_MAIL_VERB = /mail takes folders/;

let server = null;

// It counts connections and not requests, so a preconnect and a TLS attempt count too.
async function start_server() {
  const first_lines = [];
  const sockets = new Set();
  const listener = net.createServer((socket) => {
    const index = first_lines.push("(connection)") - 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.once("data", (data) => {
      first_lines[index] = data.toString("latin1").split("\r\n")[0];
      socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
  });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return { port: listener.address().port, first_lines, close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); listener.close(() => resolve()); }) };
}

const json_of = (answer) => {
  if (answer.status !== 0) throw new Error(`the CLI answered no JSON: ${answer.out}`);
  return JSON.parse(answer.out.replace(/^<<<UNTRUSTED .*$/m, "").replace(/^<<<END .*$/m, ""));
};

// The refusals of `linked_document`, its answer with the setting on, and `mail download` of an address on this machine, which the CLI must refuse with no request.
async function check_linked_document(instance, ctx, { ids, plan, other_ref, attachment_ref, web, tell_settings, cli }) {
  const { check, note, piece_dir } = ctx;
  const { app } = instance;
  const kind = "bridge";
  const asked = async (id, ref) => {
    // The host takes 10 requests a second.
    await sleep(200);
    return ask_bridge(piece_dir, { verb: "linked_document", id, ref });
  };
  const id = ids["links-html"];
  const off = await asked(id, plan.ref);
  if (off.message === "unknown verb") return note(app, kind, "linked documents not run", "the DesertFox host does not know the verb linked_document");
  const check_refusal = (name, answer, text) => check(app, kind, name, answer.ok === false && answer.message.includes(text) && !JSON.stringify(answer).includes("127.0.0.1"), JSON.stringify(answer));
  check_refusal("a linked document is refused while its setting is at its default", off, "link downloads are off");

  await tell_settings({ bridge_allow_link_downloads: true });
  await sleep(1000);
  const answer = await asked(id, plan.ref);
  check(app, kind, "with the setting on the ref gives the address and the name", JSON.stringify(answer) === JSON.stringify({ ok: true, url: `https://${web}/r/secure`, name: "Plan.docx" }), JSON.stringify(answer));
  const no_link = "no such document link in the message";
  check_refusal("a made-up ref is refused", await asked(id, "0".repeat(32)), no_link);
  check_refusal("the ref of a link in another message is refused", await asked(id, other_ref), no_link);
  check_refusal("the ref of an attachment is refused", await asked(id, attachment_ref), no_link);
  check_refusal("an unknown message is refused", await asked(999999, plan.ref), "no such message");

  const saved_dir = join(piece_dir, "downloaded");
  mkdirSync(saved_dir);
  const download = cli.desertfox("mail", "download", String(id), plan.ref, saved_dir);
  if (UNKNOWN_MAIL_VERB.test(download.out)) note(app, kind, "mail download not run", "the DesertFox CLI does not know the verb");
  else check(app, kind, "mail download refuses an address on this machine, sends no request and saves nothing", cli.refused_with(download, "no request was sent") && readdirSync(saved_dir).length === 0, cli.show(download));

  for (const name of ["bridge_share_headers", "bridge_share_bodies", "bridge_allow_link_downloads"]) {
    await tell_settings({ bridge_allow_link_downloads: true, [name]: false });
    await sleep(1000);
    check_refusal(`with ${name} off again the same ref is refused`, await asked(id, plan.ref), "link downloads are off");
  }
  await tell_settings({});
  await sleep(1000);
}

async function run_bridge_links(instance, ctx) {
  const { check, note, show_folder, wait_for, wait_for_state, piece_dir } = ctx;
  const { app } = instance;
  const kind = "bridge";
  const missing = [DESERTFOX_HOST, BRIDGE_HOST, DESERTFOX_CLI].find((path) => !existsSync(path));
  if (missing) return note(app, kind, "links not run", `no ${missing}; set E2E_DESERTFOX_HOST to the DesertFox host beside the bridge host and the CLI`);
  const { desertfox, show, refused_with } = bridge_cli(piece_dir);
  const tell_settings = (settings) => instance.ask("tell_desertbird", 20000, { message: { desertbird_settings: { ...SHARED, ...settings } } });
  await wait_for_state(instance, mail_window_ready);
  await tell_settings({});
  let connected = desertfox("state");
  for (let tries = 0; tries < 40 && connected.status !== 0; tries++) {
    await sleep(500);
    connected = desertfox("state");
  }
  if (!check(app, kind, "the bridge host connects and answers state", connected.status === 0, show(connected))) return;

  // Thunderbird reads an mbox with no summary file only when the folder shows. No message is selected, so none is displayed.
  await show_folder(instance, "/Links");
  const listed_messages = () => {
    const folder = json_of(desertfox("mail", "folders", "--json")).folders.find((each) => each.path === "/Links");
    return Object.fromEntries(json_of(desertfox("mail", "list", folder.id, "--json")).messages.map((message) => [message.subject, message.id]));
  };
  const ids = await wait_for(instance, "every message of the Links folder", async () => listed_messages(), (found) => Object.keys(found).length === 2, { timeout_ms: 20000, step_ms: 500, show: JSON.stringify });
  const read = (id) => json_of(desertfox("mail", "read", String(id), "--json"));
  const attachments_of = (id) => json_of(desertfox("mail", "attachments", String(id), "--json"));

  const web = `127.0.0.1:${server.port}`;
  const message = read(ids["links-html"]);
  check(app, kind, "the body still comes from the plain part", message.body.trim() === "Hello from the plain part.", JSON.stringify(message.body));
  const [quote, plan, unsubscribe] = message.links;
  check(app, kind, "the links are the two documents and the other link, in order", message.links.length === 3 && message.links_truncated === false, JSON.stringify(message.links));
  check(app, kind, "no link of an attached page or message is reported", !JSON.stringify(message).includes("attached.example"), JSON.stringify(message.links.map((link) => link.host)));
  check(app, kind, "an http document has its address and no ref", quote.kind === "document" && quote.text === "Quote 12.pdf" && quote.host === web && quote.url === `http://${web}/r/quote` && quote.matched_by === "text" && !("ref" in quote), JSON.stringify(quote));
  check(app, kind, "an https document has a ref, and its picture link and text link are one row", plan.kind === "document" && plan.text === "Plan.docx" && plan.url === `https://${web}/r/secure` && REF.test(plan.ref), JSON.stringify(plan));
  check(app, kind, "another link has its text and host only", JSON.stringify(unsubscribe) === JSON.stringify({ kind: "other", text: "Unsubscribe", host: "news.example" }), JSON.stringify(unsubscribe));
  check(app, kind, "the pictures are counted", JSON.stringify(message.pictures) === JSON.stringify({ remote: 5, remote_tiny: 1, data: 1, embedded: 3 }), JSON.stringify(message.pictures));
  check(app, kind, "a second read gives the same ref", read(ids["links-html"]).links[1].ref === plan.ref);

  const plain = read(ids["links-plain"]);
  check(app, kind, "a plain message gives the addresses in its text", plain.links.length === 2 && plain.links[0].url === `https://${web}/files/offer.pdf` && REF.test(plain.links[0].ref) && plain.links[1].kind === "other" && !("url" in plain.links[1]), JSON.stringify(plain.links));

  const list = attachments_of(ids["links-html"]);
  note(app, kind, "the parts Thunderbird lists", JSON.stringify(list.attachments.map(({ ref: _ref, ...row }) => row)));
  check(app, kind, "the list counts the linked documents", list.linked_documents === 2, JSON.stringify(list.linked_documents));
  const images = list.attachments.filter((row) => row.content_type === "image/png");
  check(app, kind, "every embedded picture is listed and marked inline, and the attached file is not", images.length === 3 && images.every((row) => row.inline === true) && list.attachments.find((row) => row.name === "attached.pdf")?.inline === false);
  const saved_dir = join(piece_dir, "saved");
  mkdirSync(saved_dir);
  for (const [index, [name, bytes]] of Object.entries(pictures).entries()) {
    const row = images[index] ?? { part: "9.9", ref: "0".repeat(32) };
    const answer = desertfox("mail", "save-attachment", String(ids["links-html"]), row.part, row.ref, saved_dir, "--name", `${name}.png`);
    const path = join(saved_dir, `${name}.png`);
    check(app, kind, `the embedded picture ${name} is saved with every byte`, answer.status === 0 && existsSync(path) && readFileSync(path).equals(bytes), show(answer));
    // The host takes 10 requests a second.
    await sleep(300);
  }
  const crossed = desertfox("mail", "save-attachment", String(ids["links-html"]), images[0]?.part ?? "9.9", plan.ref, saved_dir, "--name", "crossed.png");
  check(app, kind, "the ref of a link saves no attachment", crossed.status !== 0 && !existsSync(join(saved_dir, "crossed.png")), show(crossed));

  await check_linked_document(instance, ctx, { ids, plan, other_ref: plain.links[0].ref, attachment_ref: list.attachments[0].ref, web, tell_settings, cli: { desertfox, show, refused_with } });

  await tell_settings({ bridge_share_bodies: false });
  await sleep(1000);
  const refused = desertfox("mail", "read", String(ids["links-html"]), "--json");
  check(app, kind, "with body sharing off the read gives no link", refused_with(refused, "body sharing is off") && !refused.out.includes(web), show(refused));
  const counted = desertfox("mail", "attachments", String(ids["links-html"]), "--json");
  check(app, kind, "with body sharing off the list gives the count and nothing of a link", json_of(counted).linked_documents === 2 && !/127\.0\.0\.1|Quote|Plan|news\.example/.test(counted.out), show(counted));

  await sleep(LATE_LOAD_MS);
  check(app, kind, "the reads and the linked document answers made no connection to the server the message points at", server.first_lines.length === 0, JSON.stringify(server.first_lines));
  await instance.ask("select:links-html@fixture.invalid", 30000);
  const shown = await wait_for(instance, "the shown message to load its pictures", async () => server.first_lines.length, (count) => count > 0, { timeout_ms: 15000, step_ms: 250, soft: true });
  check(app, kind, "showing the message does connect, so the server would have seen a load", shown > 0, JSON.stringify(server.first_lines));
  check(app, kind, "the app survived", instance.exited() === null);
}

export const piece = {
  kind: "bridge",
  section: "links",
  profile_kind: "bridge_links",
  seeds: { desertbird_settings: SHARED },
  extra_script: SETTINGS_SCRIPT,
  prepare: (work_dir) => install_bridge_host(work_dir),
  before_start: async () => {
    // A piece whose app failed to start never ran its `finally`, so its server would stay open beside this one.
    await server?.close();
    server = await start_server();
    process.env.E2E_LINKS_PORT = String(server.port);
    return null;
  },
  run: async (instance, ctx) => {
    try {
      await run_bridge_links(instance, ctx);
    } finally {
      await server?.close();
      server = null;
    }
  },
};
