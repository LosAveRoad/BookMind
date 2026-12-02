import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  MessageSquarePlus,
  RotateCcw,
  Search,
  Settings2,
  Square,
  X
} from 'lucide-react';
import {
  askRagStream,
  getLlmSettings,
  listBooks,
  resetLlmSettings,
  searchRag,
  updateLlmSettings
} from './api.js';
import {
  createEmptySession,
  deriveSessionTitle,
  loadCompanionStore,
  saveCompanionStore
} from './companionStorage.js';
import GrokBot from './components/GrokBot.jsx';
import GradientText from './components/reactbits/GradientText.jsx';
import ShinyText from './components/reactbits/ShinyText.jsx';
import SpotlightCard from './components/reactbits/SpotlightCard.jsx';

const ERROR_GUIDES = {
  LLM_NOT_CONFIGURED: '尚未配置模型 API Key。点击上方「模型配置」即可保存并立即生效（也可通过环境变量 BOOKMIND_LLM_API_KEY 注入）；本地原文检索与章节阅读不受影响。',
  LLM_TIMEOUT: '模型响应超时，请稍后重试，或缩小检索范围后再提问。',
  LLM_UPSTREAM_ERROR: '上游模型服务返回错误，请检查接口地址、模型名、网络或 API Key 后重试。',
  LLM_MALFORMED_RESPONSE: '模型返回内容无法解析，请重试。',
  NO_EVIDENCE_FOUND: '本地书库没有匹配的原文证据，换个关键词，或先上传相关书籍。',
  INVALID_QUESTION: '请先输入一个具体问题。',
  INDEX_ERROR: '本地检索索引暂时不可用，请稍后重试。'
};

const PROVIDER_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { id: 'ollama', label: '本地 Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }
];

const MODE_TABS = [
  { id: 'ask', label: '伴读问答' },
  { id: 'search', label: '原文检索' }
];

const STARTERS = [
  '这本书的核心论点是什么？',
  'RAG 为什么要强制引用原文？',
  '用一个比喻解释这一章'
];

const TURN_MOTION = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.26, ease: 'easeOut' }
};

function HighlightedExcerpt({ text }) {
  const raw = String(text || '');
  const parts = raw.split(/(<mark>[\s\S]*?<\/mark>)/gi);
  return parts.map((part, index) => {
    const match = /^<mark>([\s\S]*?)<\/mark>$/i.exec(part);
    if (match) {
      return <mark key={index} className="excerpt-mark">{match[1]}</mark>;
    }
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

function renderInlineFormatting(text, keyPrefix) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((segment, idx) => {
    const bold = /^\*\*([^*]+)\*\*$/.exec(segment);
    if (bold) {
      return <strong key={`${keyPrefix}-b-${idx}`}>{bold[1]}</strong>;
    }
    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{segment}</React.Fragment>;
  });
}

function answerWithCitations(content, citations, onOpenCitation) {
  return content.split(/(\[\d+\])/g).map((part, index) => {
    const match = /^\[(\d+)\]$/.exec(part);
    const citation = match ? citations.find((item) => item.refNumber === Number(match[1])) : null;
    if (!citation) return <React.Fragment key={index}>{renderInlineFormatting(part, index)}</React.Fragment>;
    return (
      <button
        key={index}
        type="button"
        className="answer-ref"
        title={`跳转到 ${citation.bookTitle} ${citation.locator}`}
        onClick={() => onOpenCitation(citation)}
      >
        {part}
      </button>
    );
  });
}

function EvidenceCard({ evidence, index, onOpenCitation, searchKeyword = '' }) {
  const refNumber = evidence.refNumber || index + 1;
  const rawExcerpt = evidence.excerpt || evidence.snippet || '';
  const cleanExcerpt = rawExcerpt.replace(/<\/?mark>/gi, '');

  return (
    <SpotlightCard className="evidence-card" spotlightColor="rgba(158, 179, 210, 0.2)">
      <header>
        <span className="evidence-ref">[{refNumber}]</span>
        <div>
          <strong>{evidence.bookTitle}</strong>
          <small>{evidence.chapterTitle || '未命名章节'} · {evidence.locator}</small>
        </div>
      </header>
      <p><HighlightedExcerpt text={rawExcerpt} /></p>
      <button
        className="text-button"
        type="button"
        onClick={() => onOpenCitation({
          ...evidence,
          refNumber,
          excerpt: cleanExcerpt,
          rawExcerpt,
          searchKeyword
        })}
      >
        在阅读器中定位
      </button>
    </SpotlightCard>
  );
}

export default function Companion({
  onOpenCitation = () => {},
  onSettingsChanged = () => {},
  libraryVersion = 0,
  preferredBookId = '',
  openSettingsSignal = 0,
  active = true
}) {
  const [mode, setMode] = useState('ask');
  const [books, setBooks] = useState([]);
  const [store, setStore] = useState(() => loadCompanionStore());
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [appliedSearchQuery, setAppliedSearchQuery] = useState('');
  const [hits, setHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [llmSettings, setLlmSettings] = useState(null);
  const [baseUrlInput, setBaseUrlInput] = useState('https://api.openai.com/v1');
  const [modelInput, setModelInput] = useState('gpt-4o-mini');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState('');
  const [settingsError, setSettingsError] = useState('');

  const abortRef = useRef(null);
  const logRef = useRef(null);

  const activeSession = useMemo(() => (
    store.sessions.find((item) => item.id === store.activeSessionId) || store.sessions[0]
  ), [store]);

  const messages = activeSession?.messages || [];
  const scope = activeSession?.scope || '';

  useEffect(() => {
    saveCompanionStore(store);
  }, [store]);

  useEffect(() => {
    if (!active && libraryVersion === 0) return undefined;
    let cancelled = false;
    listBooks()
      .then((result) => {
        if (!cancelled) setBooks(Array.isArray(result) ? result : []);
      })
      .catch(() => {
        if (!cancelled) setBooks([]);
      });
    return () => { cancelled = true; };
  }, [libraryVersion, active]);

  useEffect(() => {
    if (typeof getLlmSettings !== 'function') return undefined;
    let cancelled = false;
    getLlmSettings()
      .then((data) => {
        if (cancelled || !data) return;
        setLlmSettings(data);
        if (data.baseUrl) setBaseUrlInput(data.baseUrl);
        if (data.model) setModelInput(data.model);
      })
      .catch(() => {
        // Keep defaults if settings endpoint is mocked out or unavailable.
      });
    return () => { cancelled = true; };
  }, [active]);

  useEffect(() => {
    if (openSettingsSignal > 0) {
      setSettingsOpen(true);
    }
  }, [openSettingsSignal]);

  useEffect(() => {
    if (!preferredBookId) return;
    setStore((current) => ({
      ...current,
      sessions: current.sessions.map((session) => (
        session.id === current.activeSessionId
          ? { ...session, scope: preferredBookId }
          : session
      ))
    }));
  }, [preferredBookId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [messages.length, activeSession?.id]);

  const groupedBooks = useMemo(() => {
    const groups = new Map();
    for (const book of books) {
      const wsName = book.workspaceName || '默认工作区';
      if (!groups.has(wsName)) groups.set(wsName, []);
      groups.get(wsName).push(book);
    }
    return Array.from(groups.entries());
  }, [books]);

  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant' && message.citations?.length);
  const citations = lastAssistant?.citations || [];
  const streaming = messages.some((message) => message.role === 'assistant' && message.streaming && message.content);
  const botState = asking ? (streaming ? 'streaming' : 'thinking') : 'idle';
  const botStatus = botState === 'idle'
    ? (llmSettings?.configured ? `READY · ${llmSettings.model || 'LLM 已就绪'}` : 'STANDBY · 本地检索就绪')
    : botState === 'thinking'
      ? 'RETRIEVING · 检索原文中'
      : 'STREAMING · 生成回答中';

  function updateSession(sessionId, updater) {
    setStore((current) => ({
      ...current,
      sessions: current.sessions.map((session) => (
        session.id === sessionId ? updater(session) : session
      ))
    }));
  }

  function setScope(nextScope) {
    if (!activeSession) return;
    updateSession(activeSession.id, (session) => ({ ...session, scope: nextScope }));
  }

  function handleNewSession() {
    if (asking) return;
    const fresh = createEmptySession(scope);
    setStore((current) => ({
      activeSessionId: fresh.id,
      sessions: [fresh, ...current.sessions]
    }));
    setAskError(null);
    setMode('ask');
  }

  function handleSelectSession(sessionId) {
    if (asking || sessionId === store.activeSessionId) return;
    setStore((current) => ({ ...current, activeSessionId: sessionId }));
    setAskError(null);
  }

  function handleDeleteSession(event, sessionId) {
    event.stopPropagation();
    if (asking) return;
    setStore((current) => {
      const remaining = current.sessions.filter((item) => item.id !== sessionId);
      if (!remaining.length) {
        const fresh = createEmptySession();
        return { activeSessionId: fresh.id, sessions: [fresh] };
      }
      const nextActive = current.activeSessionId === sessionId ? remaining[0].id : current.activeSessionId;
      return { activeSessionId: nextActive, sessions: remaining };
    });
    setAskError(null);
  }

  function handleStop() {
    abortRef.current?.abort();
  }

  function handleClear() {
    if (asking || !activeSession) return;
    updateSession(activeSession.id, (session) => ({
      ...session,
      title: '新对话',
      updatedAt: Date.now(),
      messages: []
    }));
    setAskError(null);
  }

  function applyPreset(preset) {
    setBaseUrlInput(preset.baseUrl);
    setModelInput(preset.model);
    setSettingsNotice('');
    setSettingsError('');
  }

  async function handleSaveSettings(event) {
    event.preventDefault();
    setSavingSettings(true);
    setSettingsNotice('');
    setSettingsError('');
    try {
      const payload = {
        baseUrl: baseUrlInput.trim(),
        model: modelInput.trim()
      };
      if (apiKeyInput.trim()) {
        payload.apiKey = apiKeyInput.trim();
      }
      const updated = await updateLlmSettings(payload);
      setLlmSettings(updated);
      if (updated?.baseUrl) setBaseUrlInput(updated.baseUrl);
      if (updated?.model) setModelInput(updated.model);
      setApiKeyInput('');
      setShowApiKey(false);
      setAskError(null);
      setSettingsNotice('模型配置已持久化保存到本机服务并立即生效，刷新或重启后依然保留。');
      onSettingsChanged?.(updated);
    } catch (err) {
      setSettingsError(err?.message || '保存配置失败，请检查接口地址与输入格式。');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleResetSettings() {
    setSavingSettings(true);
    setSettingsNotice('');
    setSettingsError('');
    try {
      const updated = await resetLlmSettings();
      setLlmSettings(updated);
      setBaseUrlInput(updated?.baseUrl || 'https://api.openai.com/v1');
      setModelInput(updated?.model || 'gpt-4o-mini');
      setApiKeyInput('');
      setSettingsNotice('已清除本机持久化配置，恢复为环境变量默认设置。');
      onSettingsChanged?.(updated);
    } catch (err) {
      setSettingsError(err?.message || '清除配置失败。');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleAsk(event) {
    event.preventDefault();
    const value = question.trim();
    if (!value || asking || !activeSession) return;
    const sessionId = activeSession.id;
    const history = messages.flatMap((message) => (message.content ? [{ role: message.role, content: message.content }] : []));
    const assistantId = `assistant-${Date.now()}-${messages.length}`;
    const userMsg = { id: `user-${Date.now()}-${messages.length}`, role: 'user', content: value };
    const assistantMsg = { id: assistantId, role: 'assistant', content: '', citations: [], streaming: true };

    updateSession(sessionId, (session) => {
      const nextMessages = [...session.messages, userMsg, assistantMsg];
      return {
        ...session,
        title: deriveSessionTitle(nextMessages),
        updatedAt: Date.now(),
        messages: nextMessages
      };
    });

    setQuestion('');
    setAsking(true);
    setAskError(null);
    const controller = new AbortController();
    abortRef.current = controller;

    const updateAssistant = (updater) => updateSession(sessionId, (session) => ({
      ...session,
      updatedAt: Date.now(),
      messages: session.messages.map((message) => (message.id === assistantId ? updater(message) : message))
    }));

    try {
      const { model } = await askRagStream(
        { question: value, bookId: scope || undefined, topK: 5, history },
        {
          signal: controller.signal,
          onCitations: (list) => updateAssistant((message) => ({ ...message, citations: list })),
          onDelta: (delta) => updateAssistant((message) => ({ ...message, content: message.content + delta })),
          onDone: (doneModel) => updateAssistant((message) => ({ ...message, streaming: false, model: doneModel }))
        }
      );
      updateAssistant((message) => ({ ...message, streaming: false, model: message.model || model }));
    } catch (error) {
      const aborted = error?.name === 'AbortError';
      if (aborted) {
        updateAssistant((message) => ({ ...message, streaming: false }));
      } else {
        updateAssistant((message) => ({ ...message, streaming: false, errorCode: error?.code || 'HTTP_ERROR' }));
        setAskError(error);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setAsking(false);
    }
  }

  async function handleSearch(event) {
    event.preventDefault();
    const value = searchQuery.trim();
    if (!value || searching) return;
    setSearching(true);
    setSearchError(null);
    setAppliedSearchQuery(value);
    try {
      const result = await searchRag({ query: value, bookId: scope, topK: 5 });
      setHits(Array.isArray(result) ? result : []);
    } catch (error) {
      setHits([]);
      setSearchError(error);
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="companion-view">
      <div className="companion-glow" aria-hidden="true" />

      <section className="companion-heading">
        <div className="companion-intro">
          <GrokBot state={botState} />
          <div>
            <span className="companion-status"><i className={`status-dot ${botState}`} /><ShinyText text={botStatus} /></span>
            <h2><GradientText>AI 伴读</GradientText></h2>
            <p>AI 按需自主调用本地书库检索与章节阅读工具；日常问答直接对话，涉及藏书自动召回并标注 [1][2] 原文引用。</p>
          </div>
        </div>
        <div className="companion-controls">
          <div className="companion-top-controls">
            <button
              type="button"
              className={`llm-settings-btn ${llmSettings?.configured ? 'configured' : 'unconfigured'} ${settingsOpen ? 'open' : ''}`}
              aria-expanded={settingsOpen}
              onClick={() => { setSettingsOpen((value) => !value); setSettingsNotice(''); setSettingsError(''); }}
            >
              <Settings2 size={13} aria-hidden="true" />
              <span>{llmSettings?.configured ? `模型：${llmSettings.model}` : '配置 API Key'}</span>
              <i className={`key-dot ${llmSettings?.configured ? 'on' : ''}`} aria-hidden="true" />
            </button>
            <label className="scope-field">
              <span>检索范围</span>
              <select aria-label="检索范围" value={scope} onChange={(event) => setScope(event.target.value)}>
                <option value="">全部书籍</option>
                {groupedBooks.length > 1
                  ? groupedBooks.map(([wsName, wsBooks]) => (
                    <optgroup key={wsName} label={wsName}>
                      {wsBooks.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}
                    </optgroup>
                  ))
                  : books.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}
              </select>
            </label>
          </div>
          <div className="companion-mode-row">
            {mode === 'ask' && messages.length > 0 && (
              <button
                type="button"
                className="clear-chat-button"
                disabled={asking}
                onClick={handleClear}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>清空对话</span>
              </button>
            )}
            <div className="mode-switch" role="tablist" aria-label="伴读模式">
              {MODE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === tab.id}
                  className={mode === tab.id ? 'mode-tab active' : 'mode-tab'}
                  onClick={() => setMode(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {settingsOpen && (
        <motion.form
          className="llm-settings-drawer"
          onSubmit={handleSaveSettings}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          aria-label="模型与 API Key 持久化配置"
        >
          <div className="llm-settings-head">
            <div>
              <h3><KeyRound size={15} aria-hidden="true" />模型与 API Key 配置</h3>
              <p>支持任意 OpenAI 兼容接口；配置持久化保存在本机 <code>data/llm-settings.json</code>（已加入 .gitignore），保存后无需重启立即生效。</p>
            </div>
            <button type="button" className="icon-button dark-close" aria-label="关闭模型配置" onClick={() => setSettingsOpen(false)}>
              <X size={16} />
            </button>
          </div>

          <div className="provider-presets" role="group" aria-label="常用服务预设">
            <span>快捷预设</span>
            {PROVIDER_PRESETS.map((preset) => (
              <button key={preset.id} type="button" className="preset-chip" onClick={() => applyPreset(preset)}>
                {preset.label}
              </button>
            ))}
          </div>

          <div className="llm-settings-grid">
            <label>
              <span>接口地址（Base URL）</span>
              <input
                aria-label="接口地址"
                value={baseUrlInput}
                onChange={(event) => setBaseUrlInput(event.target.value)}
                placeholder="https://api.openai.com/v1"
                disabled={savingSettings}
              />
            </label>
            <label>
              <span>模型名称（Model）</span>
              <input
                aria-label="模型名称"
                value={modelInput}
                onChange={(event) => setModelInput(event.target.value)}
                placeholder="gpt-4o-mini / deepseek-chat / qwen-plus"
                disabled={savingSettings}
              />
            </label>
            <label className="api-key-field">
              <span>
                API Key
                {llmSettings?.apiKeyMasked && (
                  <em className="masked-key-badge">当前已存：{llmSettings.apiKeyMasked}</em>
                )}
              </span>
              <div className="key-input-wrap">
                <input
                  aria-label="API Key"
                  type={showApiKey ? 'text' : 'password'}
                  autoComplete="off"
                  value={apiKeyInput}
                  onChange={(event) => setApiKeyInput(event.target.value)}
                  placeholder={llmSettings?.configured ? '留空保持当前密钥，或输入新 Key 替换' : '输入 OpenAI 兼容 API Key（Ollama 可填 ollama）'}
                  disabled={savingSettings}
                />
                <button
                  type="button"
                  className="key-toggle-btn"
                  aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  onClick={() => setShowApiKey((value) => !value)}
                >
                  {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>
          </div>

          {settingsNotice && <p className="settings-feedback ok" role="status"><Check size={14} />{settingsNotice}</p>}
          {settingsError && <p className="settings-feedback err" role="alert">{settingsError}</p>}

          <div className="llm-settings-footer">
            <small>安全说明：服务端仅回传脱敏密钥，绝不暴露明文 API Key，也不写入 Git 仓库。</small>
            <div className="llm-settings-actions">
              {llmSettings?.hasLocalOverride && (
                <button type="button" className="clear-chat-button" disabled={savingSettings} onClick={handleResetSettings}>
                  清除本地配置
                </button>
              )}
              <button type="submit" className="save-settings-btn" disabled={savingSettings}>
                {savingSettings ? '正在保存…' : '保存并立即生效'}
              </button>
            </div>
          </div>
        </motion.form>
      )}

      <div className="companion-layout">
        <section className="chat-panel" aria-label="伴读工作区">
          {mode === 'ask' ? (
            <>
              <div className="session-strip" aria-label="历史伴读会话">
                <button
                  type="button"
                  className="new-session-btn"
                  disabled={asking}
                  onClick={handleNewSession}
                >
                  <MessageSquarePlus size={13} aria-hidden="true" />
                  <span>新对话</span>
                </button>
                <div className="session-list" role="tablist" aria-label="已保存对话列表">
                  {store.sessions.map((session) => {
                    const isCurrent = session.id === activeSession?.id;
                    const turns = session.messages.filter((item) => item.role === 'user').length;
                    return (
                      <div
                        key={session.id}
                        className={`session-pill ${isCurrent ? 'active' : ''}`}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={isCurrent}
                          className="session-pill-select"
                          disabled={asking}
                          onClick={() => handleSelectSession(session.id)}
                          title={session.title}
                        >
                          <span>{session.title}</span>
                          {turns > 0 && <em>{turns}</em>}
                        </button>
                        {store.sessions.length > 1 && (
                          <button
                            type="button"
                            className="session-pill-delete"
                            aria-label={`删除会话 ${session.title}`}
                            disabled={asking}
                            onClick={(event) => handleDeleteSession(event, session.id)}
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="chat-log" ref={logRef} role="log" aria-label="伴读对话">
                {!messages.length && (
                  <div className="chat-empty">
                    <GrokBot state="idle" size={82} />
                    <h3>从一本书的疑问开始</h3>
                    <p>例如：“RAG 为什么要强制引用原文？” 模型回答会带上 [1][2] 角标，点击即可回到原文；每轮对话会自动持久保存。</p>
                    <div className="starter-row">
                      {STARTERS.map((starter) => (
                        <button key={starter} type="button" className="starter-chip" onClick={() => setQuestion(starter)}>
                          {starter}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((message) => (message.role === 'user' ? (
                  <motion.article className="chat-turn user" key={message.id} {...TURN_MOTION}>
                    <span className="turn-role">你</span>
                    <p>{message.content}</p>
                  </motion.article>
                ) : (
                  <motion.article className="chat-turn assistant" key={message.id} {...TURN_MOTION}>
                    <span className="turn-role">模型回答</span>
                    {message.content
                      ? (
                        <p className="answer-text">
                          {answerWithCitations(message.content, message.citations || [], onOpenCitation)}
                          {message.streaming && <span className="stream-caret" aria-hidden="true" />}
                        </p>
                      )
                      : message.streaming
                        ? <p className="answer-streaming"><span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>正在检索原文并生成回答…</p>
                        : <p className="answer-streaming">本次没有生成内容。</p>}
                    {message.errorCode && (
                      <p className="turn-error" role="alert">
                        [{message.errorCode}] {ERROR_GUIDES[message.errorCode] || '回答生成失败，请重试。'}
                        {message.errorCode === 'LLM_NOT_CONFIGURED' && (
                          <button type="button" className="inline-config-link" onClick={() => setSettingsOpen(true)}>
                            立即配置 API Key
                          </button>
                        )}
                      </p>
                    )}
                    {message.model && <small className="turn-model">模型：{message.model}</small>}
                  </motion.article>
                )))}
              </div>
              <form className="chat-composer" onSubmit={handleAsk}>
                <label className="composer-field">
                  <span className="sr-only">向伴读提问</span>
                  <input
                    value={question}
                    onChange={(event) => setQuestion(event.target.value)}
                    placeholder="向伴读提问，回答会标注原文引用"
                    disabled={asking}
                  />
                </label>
                {asking ? (
                  <button className="send-button stop" type="button" aria-label="停止生成" title="停止生成" onClick={handleStop}>
                    <Square size={15} strokeWidth={2.4} />
                  </button>
                ) : (
                  <button className="send-button" type="submit" aria-label="提问" title="提问" disabled={!question.trim()}>
                    <ArrowUp size={17} strokeWidth={2.4} />
                  </button>
                )}
              </form>
            </>
          ) : (
            <>
              <form className="evidence-search" onSubmit={handleSearch}>
                <label className="composer-field">
                  <span className="sr-only">检索原文关键词</span>
                  <input
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="本地检索原文，例如：蓝鹭校验词"
                  />
                </label>
                <button className="send-button" type="submit" aria-label="检索" title="检索" disabled={searching || !searchQuery.trim()}>
                  <Search size={16} strokeWidth={2.2} />
                </button>
              </form>
              {searchError && (
                <div className="notice error" role="alert">
                  <div>
                    <strong>{searchError.code || '检索失败'}</strong>
                    <p>{ERROR_GUIDES[searchError.code] || searchError.message}</p>
                  </div>
                </div>
              )}
              <div className="search-results">
                {!hits.length && !searching && (
                  <p className="search-hint">纯本地 Lucene BM25 检索，不依赖模型服务。命中的原文会高亮显示并支持一键定位。</p>
                )}
                {hits.map((hit, index) => (
                  <EvidenceCard
                    key={`${hit.chunkId || hit.locator}-${index}`}
                    evidence={hit}
                    index={index}
                    searchKeyword={appliedSearchQuery}
                    onOpenCitation={onOpenCitation}
                  />
                ))}
              </div>
            </>
          )}
        </section>

        <aside className="evidence-panel" aria-label="本地原文证据">
          <header>
            <h3>原文证据</h3>
            <span className="evidence-badge">本地 Lucene</span>
          </header>
          <p className="evidence-hint">以下片段来自本地书库检索，不是模型生成内容。</p>
          {askError && mode === 'ask' && (
            <div className="evidence-error" role="status">
              <strong>{askError.code || 'HTTP_ERROR'}</strong>
              <p>{ERROR_GUIDES[askError.code] || askError.message}</p>
              <small>本地检索与阅读仍然可用，可切换到「原文检索」。</small>
              {askError.code === 'LLM_NOT_CONFIGURED' && (
                <button type="button" className="inline-config-btn" onClick={() => setSettingsOpen(true)}>
                  <KeyRound size={12} />去配置 API Key
                </button>
              )}
            </div>
          )}
          {mode === 'ask' && (citations.length
            ? citations.map((citation, index) => (
              <EvidenceCard
                key={`${citation.bookId}-${citation.locator}-${citation.refNumber || index}`}
                evidence={citation}
                index={index}
                onOpenCitation={onOpenCitation}
              />
            ))
            : !askError && <p className="evidence-empty">提问后，命中的原文片段会按 [1][2] 顺序列在这里。</p>)}
          {mode === 'search' && (hits.length
            ? hits.map((hit, index) => (
              <EvidenceCard
                key={`panel-${hit.chunkId || hit.locator}-${index}`}
                evidence={hit}
                index={index}
                searchKeyword={appliedSearchQuery}
                onOpenCitation={onOpenCitation}
              />
            ))
            : <p className="evidence-empty">输入关键词后，这里会列出本地检索命中的原文。</p>)}
        </aside>
      </div>
    </div>
  );
}
