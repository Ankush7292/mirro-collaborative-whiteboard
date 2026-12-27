import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

/**
 * Custom WebSocket binary frame types shared by apps/sync and apps/web.
 * Types 0 and 1 match standard y-websocket sync & awareness frames.
 * Type 2 carries an explicit origin tag (e.g. "ai:<jobId>") alongside the raw Yjs
 * update bytes so every connected client can apply AI edits under ORIGIN_AI and
 * push them onto every editor's Y.UndoManager stack.
 */
export const WS_MSG_SYNC = 0;
export const WS_MSG_AWARENESS = 1;
export const WS_MSG_TAGGED_UPDATE = 2;
export const WS_MSG_ERROR = 3;
export const WS_MSG_EVENT = 4;

/**
 * Standard Yjs transaction origins.
 * Clients track [ORIGIN_LOCAL, ORIGIN_AI] in Y.UndoManager so:
 *  - Human edits remain strictly per-user (remote human edits use ORIGIN_REMOTE).
 *  - AI edits arrive tagged and are applied with ORIGIN_AI so ANY editor can undo them.
 */
export const ORIGIN_LOCAL = 'local';
export const ORIGIN_REMOTE = 'remote';
export const ORIGIN_AI = 'ai';
export const ORIGIN_RESTORE = 'restore';
export const ORIGIN_API = 'api';

export function isAiOrigin(origin: unknown): boolean {
  return typeof origin === 'string' && (origin === ORIGIN_AI || origin.startsWith(`${ORIGIN_AI}:`));
}

export function encodeTaggedUpdateMessage(originTag: string, update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_TAGGED_UPDATE);
  encoding.writeVarString(encoder, originTag);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

export function decodeTaggedUpdatePayload(decoder: decoding.Decoder): {
  originTag: string;
  update: Uint8Array;
} {
  const originTag = decoding.readVarString(decoder);
  const update = decoding.readVarUint8Array(decoder);
  return { originTag, update };
}

export function encodeErrorMessage(code: string, message: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_ERROR);
  encoding.writeVarString(encoder, code);
  encoding.writeVarString(encoder, message);
  return encoding.toUint8Array(encoder);
}

export function decodeErrorPayload(decoder: decoding.Decoder): { code: string; message: string } {
  const code = decoding.readVarString(decoder);
  const message = decoding.readVarString(decoder);
  return { code, message };
}

export function encodeEventMessage(payload: unknown): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, WS_MSG_EVENT);
  encoding.writeVarString(encoder, JSON.stringify(payload));
  return encoding.toUint8Array(encoder);
}

export function decodeEventPayload(decoder: decoding.Decoder): unknown {
  return JSON.parse(decoding.readVarString(decoder));
}
