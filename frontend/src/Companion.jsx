import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowUp, ChevronDown, RotateCcw, Search, Square } from 'lucide-react';
import { askRagStream, listBooks, searchRag } from './api.js';
import GrokBot from './components/GrokBot.jsx';
import GradientText from './components/reactbits/GradientText.jsx';
import ShinyText from './components/reactbits/ShinyText.jsx';
import SpotlightCard from './components/reactbits/SpotlightCard.jsx';

const ERROR_GUIDES = {
  LLM_NOT_CONFIGURED: '后端未配置模型密钥。请设置环境变量 BOOKMIND_LLM_API_KEY 后重启后端；本地原文检索与章节阅读不受影响。',
  LLM_TIMEOUT: '模型响应超时，请稍后重试，或缩小检索范围后再提问。',
  LLM_UPSTREAM_ERROR: '上游模型服务返回错误，请检查网络和模型服务状态后重试。',
  LLM_MALFORMED_RESPONSE: '模型返回内容无法解析，请重试。',
  NO_EVIDENCE_FOUND: '本地书库没有匹配的原文证据，换个关键词，或先上传相关书籍。',
  INVALID_QUESTION: '请先输入一个具体问题。',
  INDEX_ERROR: '本地检索索引暂时不可用，请稍后重试。'
};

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

function answerWithCitations(content, citations, onOpenCitation) {
  return content.split(/(\[\d+\])/g).map((part, index) => {
    const match = /^\[(\d+)\]$/.exec(part);
    const citation = match ? citations.find((item) => item.refNumber === Number(match[1])) : null;
    if (!citation) return <React.Fragment key={index}>{part}</React.Fragment>;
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
  libraryVersion = 0,
  preferredBookId = '',
  active = true
}) {
  const [mode, setMode] = useState('ask');
  const [books, setBooks] = useState([]);
  const [scope, setScope] = useState('');
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState([]);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [appliedSearchQuery, setAppliedSearchQuery] = useState('');
  const [hits, setHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);
  const abortRef = useRef(null);
  const logRef = useRef(null);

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
    if (preferredBookId) setScope(preferredBookId);
  }, [preferredBookId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [messages]);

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
    ? 'STANDBY · 本地检索就绪'
    : botState === 'thinking'
      ? 'RETRIEVING · 检索原文中'
      : 'STREAMING · 生成回答中';

  function handleStop() {
    abortRef.current?.abort();
  }

  function handleClear() {
    if (asking) return;
    setMessages([]);
    setAskError(null);
  }

  async function handleAsk(event) {
    event.preventDefault();
    const value = question.trim();
    if (!value || asking) return;
    const history = messages.flatMap((message) => (message.content ? [{ role: message.role, content: message.content }] : []));
    const assistantId = `assistant-${messages.length}`;
    setMessages((current) => [
      ...current,
      { id: `user-${current.length}`, role: 'user', content: value },
      { id: assistantId, role: 'assistant', content: '', citations: [], streaming: true }
    ]);
    setQuestion('');
    setAsking(true);
    setAskError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    const updateAssistant = (updater) => setMessages((current) => current.map(
      (message) => (message.id === assistantId ? updater(message) : message)
    ));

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
            <p>先在本机书库检索原文，再交给 OpenAI 兼容模型作答；回答与证据严格分区。</p>
          </div>
        </div>
        <div className="companion-controls">
          <label className="scope-field">
            <span>检索范围</span>
            <span className="select-wrap">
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
              <ChevronDown size={13} className="select-chevron" aria-hidden="true" />
            </span>
          </label>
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

      <div className="companion-layout">
        <section className="chat-panel" aria-label="伴读工作区">
          {mode === 'ask' ? (
            <>
              <div className="chat-log" ref={logRef} role="log" aria-label="伴读对话">
                {!messages.length && (
                  <div className="chat-empty">
                    <GrokBot state="idle" size={82} />
                    <h3>从一本书的疑问开始</h3>
                    <p>例如：“RAG 为什么要强制引用原文？” 模型回答会带上 [1][2] 角标，点击即可回到原文。</p>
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
