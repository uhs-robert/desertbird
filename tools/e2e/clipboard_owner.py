"""Owns the clipboard of a headless session and offers several formats at once, as a browser does. `wl-copy` offers one.

    WAYLAND_DISPLAY=... XDG_RUNTIME_DIR=... python3 clipboard_owner.py [--delay-ms N] <type>=<file>...

Prints "ready" once it owns the clipboard, and "sent <type>" for each request, which it answers after N ms. Ends when another program copies. Speaks the Wayland protocol itself (wlr-data-control), because Python's standard library can take the file descriptor of a request and Node's cannot.
"""

import os
import socket
import struct
import sys
import time

DISPLAY, REGISTRY, SYNC, SEAT, MANAGER, DEVICE, SOURCE, LAST_SYNC = range(1, 9)


def string(text):
    raw = text.encode() + b"\0"
    return struct.pack("<I", len(raw)) + raw + b"\0" * (-len(raw) % 4)


def read_string(body, at=0):
    (length,) = struct.unpack_from("<I", body, at)
    return body[at + 4 : at + 3 + length].decode(), at + 4 + (length + 3 & ~3)


class Wire:
    def __init__(self):
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.connect(os.path.join(os.environ["XDG_RUNTIME_DIR"], os.environ["WAYLAND_DISPLAY"]))
        self.bytes = b""
        self.fds = []

    def send(self, target, opcode, body=b""):
        self.socket.sendall(struct.pack("<II", target, (8 + len(body)) << 16 | opcode) + body)

    def event(self):
        while len(self.bytes) < 8 or len(self.bytes) < struct.unpack_from("<I", self.bytes, 4)[0] >> 16:
            data, fds, _flags, _address = socket.recv_fds(self.socket, 65536, 16)
            if not data:
                sys.exit(0)
            self.bytes += data
            self.fds += fds
        sender, word = struct.unpack_from("<II", self.bytes)
        body, self.bytes = self.bytes[8 : word >> 16], self.bytes[word >> 16 :]
        if sender == DISPLAY and word & 0xFFFF == 0:
            sys.exit(f"the compositor refused: {read_string(body, 8)[0]}")
        return sender, word & 0xFFFF, body


def main(args):
    delay_ms = 0
    if args[0] == "--delay-ms":
        delay_ms, args = int(args[1]), args[2:]
    offers = dict(arg.split("=", 1) for arg in args)
    wire = Wire()
    wire.send(DISPLAY, 1, struct.pack("<I", REGISTRY))
    wire.send(DISPLAY, 0, struct.pack("<I", SYNC))
    names = {}
    while True:
        sender, _opcode, body = wire.event()
        if sender == SYNC:
            break
        if sender == REGISTRY:
            interface, _end = read_string(body, 4)
            names.setdefault(interface, struct.unpack_from("<I", body)[0])
    for interface, made in (("wl_seat", SEAT), ("zwlr_data_control_manager_v1", MANAGER)):
        wire.send(REGISTRY, 0, struct.pack("<I", names[interface]) + string(interface) + struct.pack("<II", 1, made))
    wire.send(MANAGER, 1, struct.pack("<II", DEVICE, SEAT))
    wire.send(MANAGER, 0, struct.pack("<I", SOURCE))
    for mime in offers:
        wire.send(SOURCE, 0, string(mime))
    wire.send(DEVICE, 0, struct.pack("<I", SOURCE))
    wire.send(DISPLAY, 0, struct.pack("<I", LAST_SYNC))
    while True:
        sender, opcode, body = wire.event()
        if sender == LAST_SYNC:
            print("ready", flush=True)
        if sender != SOURCE:
            continue
        if opcode == 1:
            return
        mime = read_string(body)[0]
        time.sleep(delay_ms / 1000)
        with os.fdopen(wire.fds.pop(0), "wb") as pipe, open(offers[mime], "rb") as content:
            try:
                pipe.write(content.read())
            except BrokenPipeError:
                pass
        print(f"sent {mime}", flush=True)


main(sys.argv[1:])
