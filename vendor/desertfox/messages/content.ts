// STUB: DesertBird stand-in, not a DesertFox file. Stands in for src/shared/messages/content.ts.
// `command.ts` and `vim_session/session.ts` take only the `Outcome` type from it. The type is copied from DesertFox.

export type Outcome = { ok: true; cancelled?: true } | { ok: false; message: string };
