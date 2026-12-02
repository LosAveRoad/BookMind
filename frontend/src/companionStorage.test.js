import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptySession, deriveSessionTitle, loadCompanionStore, saveCompanionStore } from './companionStorage.js';

describe('companionStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists multiple sessions and clears transient streaming flags on reload', () => {
    const s1 = createEmptySession('book-1');
    s1.messages = [
      { id: 'u1', role: 'user', content: '什么是插件隔离？' },
      { id: 'a1', role: 'assistant', content: '通过独立类加载器 [1]。', citations: [{ refNumber: 1, locator: 'page:2' }], streaming: true, model: 'gpt-4o-mini' }
    ];
    s1.title = deriveSessionTitle(s1.messages);

    const s2 = createEmptySession('');
    s2.title = '第二条对话';

    saveCompanionStore({ activeSessionId: s1.id, sessions: [s1, s2] });
    const loaded = loadCompanionStore();

    expect(loaded.activeSessionId).toBe(s1.id);
    expect(loaded.sessions).toHaveLength(2);
    expect(loaded.sessions[0].title).toBe('什么是插件隔离？');
    expect(loaded.sessions[0].scope).toBe('book-1');
    expect(loaded.sessions[0].messages[1].streaming).toBe(false);
    expect(loaded.sessions[0].messages[1].citations).toHaveLength(1);
  });

  it('falls back cleanly when storage is corrupted or unavailable', () => {
    localStorage.setItem('bookmind:companion:sessions:v1', '{broken-json');
    const recovered = loadCompanionStore();
    expect(recovered.sessions).toHaveLength(1);
    expect(recovered.sessions[0].title).toBe('新对话');

    const blocked = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: vi.fn(blocked), setItem: vi.fn(blocked) });
    expect(() => saveCompanionStore(recovered)).not.toThrow();
    expect(loadCompanionStore().sessions).toHaveLength(1);
  });
});
