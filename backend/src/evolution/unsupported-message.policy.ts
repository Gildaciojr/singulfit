/** ScheduledMessage.context.source of the fixed reply to a WhatsApp message type we cannot process. */
export const UNSUPPORTED_MESSAGE_SOURCE = 'WHATSAPP_UNSUPPORTED_MESSAGE';

export const UNSUPPORTED_MESSAGE_REPLY =
  'Ainda não consigo entender esse tipo de mensagem por aqui. Pode me mandar por texto? Assim eu te respondo certinho. 💚';

/** At most one fixed reply per conversation in this window, so a burst of stickers gets one answer. */
export const UNSUPPORTED_MESSAGE_COOLDOWN_MS = 10 * 60 * 1000;

export type UnsupportedMessageKind =
  | 'STICKER'
  | 'REACTION'
  | 'LOCATION'
  | 'CONTACT'
  | 'POLL'
  | 'VIDEO';

const KINDS: readonly [string, UnsupportedMessageKind][] = [
  ['stickerMessage', 'STICKER'],
  ['reactionMessage', 'REACTION'],
  ['locationMessage', 'LOCATION'],
  ['liveLocationMessage', 'LOCATION'],
  ['contactMessage', 'CONTACT'],
  ['contactsArrayMessage', 'CONTACT'],
  ['pollCreationMessage', 'POLL'],
  ['pollCreationMessageV2', 'POLL'],
  ['pollCreationMessageV3', 'POLL'],
  ['pollUpdateMessage', 'POLL'],
  ['videoMessage', 'VIDEO'],
  ['ptvMessage', 'VIDEO'],
];

/**
 * Explicit allowlist of user-visible message types we cannot process yet.
 * Protocol/system payloads (edits, deletes, key distribution) stay unknown and silent.
 */
export function unsupportedMessageKind(
  message: Record<string, unknown>,
): UnsupportedMessageKind | null {
  for (const [key, kind] of KINDS) {
    const value = message[key];
    if (typeof value === 'object' && value !== null && !Array.isArray(value))
      return kind;
  }
  return null;
}

/** Reactions (👍 on a coach message) are acknowledgements, not requests: never answered. */
export function unsupportedMessageNeedsReply(
  kind: UnsupportedMessageKind,
): boolean {
  return kind !== 'REACTION';
}
