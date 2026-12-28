export function isApplePlatform() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

export function hasPrimaryModifier(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>) {
  if (isApplePlatform()) {
    return event.metaKey && !event.ctrlKey;
  }

  return event.ctrlKey && !event.metaKey;
}
