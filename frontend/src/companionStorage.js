const STORAGE_KEY = 'bookmind:companion:sessions:v1';
const MAX_SESSIONS = 20;
const MAX_MESSAGES_PER_SESSION = 60;

export function createEmptySession(scope = '') {
  const now = Date.now();
  return {
    id: `session-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: '新对话',
    scope: scope || '',
    updatedAt: now,
    messages: []
  };
}

export function deriveSessionTitle(messages = []) {
  const firstUser = messages.find((item) => item?.role === 'user' && String(item.content || '').trim());
  if (!firstUser) return '新对话';
  const compact = String(firstUser.content).replace(/\s+/g, ' ').trim();
  return compact.length > 18 ? `${compact.slice(0, 18)}…` : compact;
}

function sanitizeMessage(message, index) {
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return null;
  const clean = {
    id: String(message.id || `${message.role}-${index}`),
    role: message.role,
    content: String(message.content || '')
  };
  if (message.role === 'assistant') {
    clean.citations = Array.isArray(message.citations) ? message.citations : [];
    clean.streaming = false;
    if (message.model) clean.model = String(message.model);
    if (message.errorCode) clean.errorCode = String(message.errorCode);
  }
  return clean;
}

function sanitizeSession(session, index) {
  if (!session || typeof session !== 'object') return null;
  const messages = Array.isArray(session.messages)
    ? session.messages.map(sanitizeMessage).filter(Boolean).slice(-MAX_MESSAGES_PER_SESSION)
    : [];
  return {
    id: String(session.id || `session-restored-${index}`),
    title: String(session.title || '').trim() || deriveSessionTitle(messages),
    scope: typeof session.scope === 'string' ? session.scope : '',
    updatedAt: Number.isFinite(Number(session.updatedAt)) ? Number(session.updatedAt) : Date.now(),
    messages
  };
}

export function loadCompanionStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (raw && Array.isArray(raw.sessions) && raw.sessions.length) {
      const sessions = raw.sessions.map(sanitizeSession).filter(Boolean).slice(0, MAX_SESSIONS);
      if (sessions.length) {
        const activeSessionId = sessions.some((item) => item.id === raw.activeSessionId)
          ? raw.activeSessionId
          : sessions[0].id;
        return { activeSessionId, sessions };
      }
    }
  } catch {
    // Storage restrictions or malformed JSON fall back to a clean session.
  }
  const initial = createEmptySession();
  return { activeSessionId: initial.id, sessions: [initial] };
}

export function saveCompanionStore(store) {
  try {
    const sessions = (Array.isArray(store?.sessions) ? store.sessions : [])
      .map(sanitizeSession)
      .filter(Boolean)
      .slice(0, MAX_SESSIONS);
    const activeSessionId = sessions.some((item) => item.id === store?.activeSessionId)
      ? store.activeSessionId
      : (sessions[0]?.id || '');
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ activeSessionId, sessions }));
  } catch {
    // Storage restrictions must never interrupt chatting.
  }
}
