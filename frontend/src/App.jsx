import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Blocks, BookOpen, KeyRound, Library, Sparkles } from 'lucide-react';
import Bookshelf from './Bookshelf.jsx';
import Companion from './Companion.jsx';
import Plugins from './Plugins.jsx';
import Reader from './Reader.jsx';

const NAV_TABS = [
  { id: 'shelf', label: '书架', Icon: Library },
  { id: 'reader', label: '阅读器', Icon: BookOpen },
  { id: 'companion', label: 'AI 伴读', Icon: Sparkles },
  { id: 'plugins', label: '插件管理', Icon: Blocks }
];

function stripMarkTags(value) {
  return String(value || '').replace(/<\/?mark>/gi, '');
}

export function extractCitationKeyword(citation) {
  const raw = String(citation?.rawExcerpt || citation?.excerpt || citation?.snippet || '');
  const plain = stripMarkTags(raw).replace(/^[\s.…]+|[\s.…]+$/g, '');
  const explicit = String(citation?.searchKeyword || '').trim();
  if (explicit) {
    const isCrossLingual = Boolean(plain)
      && (/[\u4e00-\u9fff]/.test(explicit) !== /[\u4e00-\u9fff]/.test(plain))
      && !plain.toLowerCase().includes(explicit.toLowerCase());
    if (!isCrossLingual) return explicit;
  }

  const adjacentMarked = raw.match(/(?:<mark>[^<]+<\/mark>)+/gi);
  if (adjacentMarked?.length) {
    const joined = adjacentMarked
      .map((group) => stripMarkTags(group).trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)[0];
    if (joined) return joined;
  }

  if (!plain) return '';
  const firstSegment = plain
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .find(Boolean) || plain;
  const compact = firstSegment.replace(/\s+/g, ' ').trim();
  return compact.length > 24 ? compact.slice(0, 24) : compact;
}

export default function App() {
  const [activeTab, setActiveTab] = useState('shelf');
  const [selectedBook, setSelectedBook] = useState(null);
  const [readerTarget, setReaderTarget] = useState(null);
  const [companionBookId, setCompanionBookId] = useState('');
  const [openSettingsSignal, setOpenSettingsSignal] = useState(0);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [health, setHealth] = useState({ status: 'CHECKING', spiApiVersion: '-', llmConfigured: false });

  const refreshHealth = useCallback(() => {
    let cancelled = false;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (!cancelled) setHealth(data);
      })
      .catch(() => {
        if (!cancelled) setHealth({ status: 'OFFLINE', spiApiVersion: '-', llmConfigured: false });
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => refreshHealth(), [refreshHealth]);

  function openCompanionSettings() {
    setOpenSettingsSignal((count) => count + 1);
    setActiveTab('companion');
  }

  function openBook(book) {
    setSelectedBook(book);
    setReaderTarget(null);
    setActiveTab('reader');
  }

  function askAboutBook(book) {
    if (!book?.id) return;
    setCompanionBookId(book.id);
    setActiveTab('companion');
  }

  function openCitation(citation) {
    if (!citation?.bookId) return;
    setSelectedBook({ id: citation.bookId, title: citation.bookTitle || '未命名书籍' });
    setReaderTarget({ locator: citation.locator, keyword: extractCitationKeyword(citation) });
    setActiveTab('reader');
  }

  function handleLibraryChanged() {
    setLibraryVersion((version) => version + 1);
  }

  return (
    <div className="bm-shell">
      <div className="bm-ambient-bg" aria-hidden="true" />

      <header className="bm-header">
        <button type="button" className="bm-brand" onClick={() => setActiveTab('shelf')}>
          <span className="bm-logo-frame">
            <img src="/logo.png" alt="BookMind logo" className="bm-logo" />
          </span>
          <div>
            <h1>BookMind</h1>
            <p>工作区电子书库与 AI 伴读</p>
          </div>
        </button>

        <nav className="bm-nav" aria-label="主导航">
          {NAV_TABS.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                className={active ? 'bm-tab active' : 'bm-tab'}
                onClick={() => setActiveTab(id)}
              >
                {active && (
                  <motion.span
                    layoutId="bm-nav-pill"
                    className="bm-tab-pill"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  />
                )}
                <span className="bm-tab-content">
                  <Icon size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{label}</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="bm-header-right">
          <button
            type="button"
            className={`bm-key-shortcut ${health.llmConfigured ? 'configured' : ''}`}
            onClick={openCompanionSettings}
            title="配置 OpenAI / DeepSeek / 通义千问等伴读模型与 API Key"
          >
            <KeyRound size={13} aria-hidden="true" />
            <span>{health.llmConfigured ? (health.llmModel || '模型已配') : '配置 API Key'}</span>
          </button>
          <div className="bm-status" data-testid="health-badge">
            <span className={`health-dot ${health.status === 'UP' ? 'online' : ''}`} />
            <span>后端状态: <strong>{health.status}</strong> · SPI v{health.spiApiVersion}</span>
          </div>
        </div>
      </header>

      <main className="bm-main">
        {activeTab === 'shelf' && (
          <Bookshelf
            onOpenBook={openBook}
            onAskBook={askAboutBook}
            onLibraryChanged={handleLibraryChanged}
          />
        )}
        {activeTab === 'reader' && (
          <Reader
            key={`${selectedBook?.id || 'none'}:${readerTarget?.locator || ''}:${readerTarget?.keyword || ''}`}
            book={selectedBook}
            target={readerTarget}
            onBackToShelf={() => setActiveTab('shelf')}
            onAskBook={askAboutBook}
          />
        )}
        <div className={activeTab === 'companion' ? 'tab-panel' : 'tab-panel tab-panel-hidden'}>
          <Companion
            onOpenCitation={openCitation}
            onSettingsChanged={refreshHealth}
            libraryVersion={libraryVersion}
            preferredBookId={companionBookId}
            openSettingsSignal={openSettingsSignal}
            active={activeTab === 'companion'}
          />
        </div>
        {activeTab === 'plugins' && <Plugins onOpenLlmSettings={openCompanionSettings} />}
      </main>
    </div>
  );
}
