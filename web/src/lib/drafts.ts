// The bottom nav badge listens for this after a draft is created, confirmed or dismissed,
// or after new WhatsApp chats were read, so the count never waits for the next navigation.
const EVENT = 'onyah:drafts-changed';

export function notifyDraftsChanged() {
  window.dispatchEvent(new Event(EVENT));
}

export function onDraftsChanged(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
}
