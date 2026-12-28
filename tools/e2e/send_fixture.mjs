// The drafts of the `bridge_send` kind, for what `mail draft` cannot write: attachments, Bcc, other identities and the options of a draft.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const MANY_RECIPIENTS = Array.from({ length: 20 }, (_, index) => `person${index + 1}@example.org`);

const draft_info = ({ vcard = 0, receipt = 0, dsn = 0, reminder = 0 } = {}) => `internal/draft; vcard=${vcard}; receipt=${receipt}; DSN=${dsn}; uuencode=0; attachmentreminder=${reminder}; deliveryformat=4`;

const attachment = (type, name, content) => [`Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, "Content-Transfer-Encoding: base64", "", Buffer.from(content).toString("base64").replace(/.{72}/g, "$&\n")];

const DRAFTS = [
  { id: "typical", headers: ["From: E2E <e2e@fixture.invalid>", "To: Dana Example <dana@example.org>, lee@example.org", "Cc: sam@example.org", "Bcc: audit@example.org", "Reply-To: team@example.org"], subject: "Meeting today", attachments: [["application/pdf", "agenda.pdf", "x".repeat(48 * 1024)], ["text/plain", "notes.txt", "caf\u00e9\n".repeat(200)]] },
  { id: "many", headers: ["From: E2E <e2e@fixture.invalid>", `To: ${MANY_RECIPIENTS.join(",\n ")}`], subject: "Twenty people" },
  { id: "options", headers: ["From: E2E <e2e@fixture.invalid>", "To: dana@example.org"], subject: "Asks for all", info: { vcard: 1, receipt: 1, dsn: 1 } },
  { id: "reminder", headers: ["From: E2E <e2e@fixture.invalid>", "To: dana@example.org"], subject: "Remind me", info: { reminder: 1 } },
  { id: "second-identity", key: "id2", headers: ["From: Second <second@fixture.invalid>", "To: dana@example.org"], subject: "From the second account" },
  { id: "no-key", key: null, headers: ["From: Second <second@fixture.invalid>", "To: dana@example.org"], subject: "No identity key" },
  { id: "signs", key: "id3", headers: ["From: Signs <signs@fixture.invalid>", "To: dana@example.org"], subject: "Signed on send" },
  { id: "encrypts", key: "id4", headers: ["From: Encrypts <encrypts@fixture.invalid>", "To: dana@example.org"], subject: "Encrypted on send" },
  { id: "crowded", headers: ["From: E2E <e2e@fixture.invalid>", `To: ${MANY_RECIPIENTS.join(",\n ")}`, `Reply-To: ${MANY_RECIPIENTS.map((address) => `reply-${address}`).join(",\n ")}`], subject: "Too tall for the window" },
  ...["denied", "deleted", "elsewhere", "killed", "queued", "restarted", "refused-person", "refused-message", "no-server", "no-copy", "reset", "dropped", "certificate", "password"].map((id) => ({ id, headers: ["From: E2E <e2e@fixture.invalid>", "To: dana@example.org"], subject: `Draft ${id}` })),
];

function draft_text({ id, key = "id1", headers, subject, info, attachments = [] }, index) {
  const time = new Date(Date.UTC(2026, 1, 1, 0, index)).toUTCString();
  const text = ["Content-Type: text/html; charset=UTF-8", "", `<html><head></head><body><p>Body of ${id}, mispeled.</p></body></html>`];
  const body = attachments.length === 0 ? text : ['Content-Type: multipart/mixed; boundary="sendboundary"', "", ...[text, ...attachments.map((parts) => attachment(...parts))].flatMap((part) => ["--sendboundary", ...part, ""]), "--sendboundary--"];
  return [`From - ${time}`, "X-Mozilla-Status: 0001", "X-Mozilla-Status2: 00000000", `X-Mozilla-Draft-Info: ${draft_info(info)}`, ...(key ? [`X-Identity-Key: ${key}`] : []), `Message-ID: <${id}@drafts.invalid>`, `Date: ${time.replace("GMT", "+0000")}`, "MIME-Version: 1.0", ...headers, `Subject: ${subject}`, ...body, "", ""].join("\n");
}

export const write_send_drafts = (folder_dir) => {
  writeFileSync(join(folder_dir, "Drafts"), DRAFTS.map(draft_text).join(""));
  writeFileSync(join(folder_dir, "Sent"), "");
};

const LOCAL = "mailbox://nobody@Local%20Folders";
const identity = (key, name, address) => ({ [`mail.identity.${key}.fullName`]: name, [`mail.identity.${key}.useremail`]: address, [`mail.identity.${key}.valid`]: true, [`mail.identity.${key}.draft_folder`]: `${LOCAL}/Drafts`, [`mail.identity.${key}.fcc_folder`]: `${LOCAL}/Sent`, [`mail.identity.${key}.fcc`]: true });

// Two accounts, and an identity that signs and one that encrypts. A key id is all Thunderbird looks at before it turns either on.
export const SEND_PREFS = {
  "mail.accountmanager.accounts": "account1,account2",
  "mail.account.account1.identities": "id1,id3,id4",
  "mail.account.account2.server": "server2",
  "mail.account.account2.identities": "id2",
  "mail.server.server2.type": "pop3",
  "mail.server.server2.hostname": "pop.invalid",
  "mail.server.server2.userName": "second",
  "mail.server.server2.name": "Second",
  "mail.server.server2.storeContractID": "@mozilla.org/msgstore/berkeleystore;1",
  "mail.server.server2.check_new_mail": false,
  "mail.server.server2.login_at_startup": false,
  ...identity("id1", "E2E", "e2e@fixture.invalid"),
  "mail.identity.id1.escapedVCard": encodeURIComponent("BEGIN:VCARD\r\nVERSION:4.0\r\nFN:E2E\r\nEMAIL:e2e@fixture.invalid\r\nEND:VCARD\r\n"),
  ...identity("id2", "Second", "second@fixture.invalid"),
  ...identity("id3", "Signs", "signs@fixture.invalid"),
  "mail.identity.id3.sign_mail": true,
  "mail.identity.id3.openpgp_key_id": "0123456789ABCDEF",
  ...identity("id4", "Encrypts", "encrypts@fixture.invalid"),
  "mail.identity.id4.encryptionpolicy": 2,
  "mail.identity.id4.openpgp_key_id": "0123456789ABCDEF",
};
