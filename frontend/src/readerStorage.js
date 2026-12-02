const KEYS = {
  progress: 'bookmind:reader:progress:',
  bookmark: 'bookmind:reader:bookmark:',
  prefs: 'bookmind:reader:prefs'
};

const DEFAULT_PREFS = { fontSize: 16, theme: 'paper' };
const VALID_THEMES = new Set(['paper', 'clean', 'night']);

export function readReaderPosition(bookId, kind = 'progress') {
  try {
    const value = JSON.parse(localStorage.getItem(`${KEYS[kind]}${bookId}`));
    if (!value || !Number.isInteger(value.chapterIndex) || value.chapterIndex < 0) return null;
    return { chapterIndex: value.chapterIndex, scrollTop: Math.max(0, Number(value.scrollTop) || 0) };
  } catch {
    return null;
  }
}

export function writeReaderPosition(bookId, position, kind = 'progress') {
  try {
    localStorage.setItem(`${KEYS[kind]}${bookId}`, JSON.stringify(position));
  } catch {
    // Storage restrictions must not interrupt reading.
  }
}

export function readReaderPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.prefs));
    if (!raw || typeof raw !== 'object') return DEFAULT_PREFS;
    const size = Number(raw.fontSize);
    const fontSize = Number.isFinite(size) ? Math.min(22, Math.max(14, Math.round(size))) : DEFAULT_PREFS.fontSize;
    const theme = VALID_THEMES.has(raw.theme) ? raw.theme : DEFAULT_PREFS.theme;
    return { fontSize, theme };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeReaderPrefs(prefs) {
  try {
    localStorage.setItem(KEYS.prefs, JSON.stringify(prefs));
  } catch {
    // Storage restrictions must not interrupt reading.
  }
}
