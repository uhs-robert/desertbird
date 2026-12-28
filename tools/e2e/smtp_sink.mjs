// A mail server on this machine that delivers nothing. It takes every message, or fails in the way its `mode` names.

import net from "node:net";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import tls from "node:tls";

// `refuse_rcpt` and `refuse_data` answer 550 to a recipient or to the whole message. `drop` and `reset` have the whole message and end the connection with no answer, `reset` with a TCP reset. `hold` waits with its answer until `release()`. `ask_password` refuses every login.
const MODES = ["take", "refuse_rcpt", "refuse_data", "drop", "reset", "hold", "ask_password"];

// With `cert_dir` the server speaks TLS from the first byte with a certificate nobody trusts, made in that dir.
function untrusted_certificate(cert_dir) {
  const [key, cert] = ["key.pem", "cert.pem"].map((name) => join(cert_dir, name));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost"], { stdio: "ignore" });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

// `messages` holds each message the server had whole, taken or not, and `recipients` the envelope of each.
export async function start_smtp_sink({ cert_dir = null } = {}) {
  const messages = [];
  const recipients = [];
  const sockets = new Set();
  const held = [];
  let connections = 0;
  let mode = "take";
  const serve = (socket) => {
    connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket)).on("error", () => {});
    const say = (line) => socket.write(`${line}\r\n`);
    let waiting = "";
    let data = null;
    let envelope = [];
    const answer_message = () => {
      if (mode === "drop") return socket.destroy();
      if (mode === "reset") return socket.resetAndDestroy();
      if (mode === "hold") return held.push(() => say("250 taken"));
      say(mode === "refuse_data" ? "550 not this one" : "250 taken");
    };
    socket.setEncoding("utf8").on("data", (chunk) => {
      waiting += chunk;
      for (let end; (end = waiting.indexOf("\r\n")) >= 0; ) {
        const line = waiting.slice(0, end);
        waiting = waiting.slice(end + 2);
        if (data && line === ".") {
          messages.push(data.join("\n"));
          recipients.push(envelope);
          data = null;
          answer_message();
        } else if (data) data.push(line);
        else if (/^DATA/i.test(line)) (data = []), say("354 go on");
        else if (/^QUIT/i.test(line)) say("221 bye"), socket.end();
        else if (/^MAIL/i.test(line)) (envelope = []), say("250 ok");
        else if (/^RCPT/i.test(line) && mode === "refuse_rcpt") say("550 nobody here");
        else if (/^RCPT/i.test(line)) envelope.push(/<(.*?)>/.exec(line)?.[1]), say("250 ok");
        else if (/^EHLO/i.test(line) && mode === "ask_password") say("250-sink"), say("250 AUTH PLAIN");
        else if (/^AUTH/i.test(line)) say("535 wrong password");
        else say("250 ok");
      }
    });
    say("220 sink");
  };
  const server = cert_dir === null ? net.createServer(serve) : tls.createServer(untrusted_certificate(cert_dir), serve).on("tlsClientError", () => {});
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    port: server.address().port,
    messages,
    recipients,
    connections: () => connections,
    set_mode(name) {
      if (!MODES.includes(name)) throw new Error(`the mail server has no mode ${name}`);
      mode = name;
    },
    release: () => held.splice(0).forEach((answer) => answer()),
    close: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
