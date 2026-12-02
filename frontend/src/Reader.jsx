import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { getBook, getChapter, getChapters } from './api.js';
import Icon from './Icon.jsx';
import { readReaderPosition, readReaderPrefs, writeReaderPosition, writeReaderPrefs } from './readerStorage.js';

const THEMES = [
  { id: 'paper', label: '暖纸' },
  { id: 'clean', label: '素白' },
  { id: 'night', label: '夜读' }
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSearchRegex(keyword, flexibleWhitespace = false) {
  const escaped = escapeRegExp(keyword);
  const pattern = flexibleWhitespace ? escaped.replace(/\s+/g, '\\s+') : escaped;
  return new RegExp(`(${pattern})`, 'gi');
}

function resolveHighlightMatcher(content, keyword) {
  if (!keyword) return { regex: null, count: 0 };
  const literalRegex = buildSearchRegex(keyword, false);
  const literalMatches = content.match(literalRegex);
  if (literalMatches?.length) {
    return { regex: literalRegex, count: literalMatches.length };
  }
  if (/\s/.test(keyword)) {
    const flexRegex = buildSearchRegex(keyword, true);
    const flexMatches = content.match(flexRegex);
    if (flexMatches?.length) {
      return { regex: flexRegex, count: flexMatches.length };
    }
  }
  return { regex: literalRegex, count: 0 };
}

function HighlightedText({ text, regex }) {
  if (!regex) return text;
  const parts = text.split(regex);
  return parts.map((part, index) => (index % 2 === 1
    ? <mark key={index}>{part}</mark>
    : <React.Fragment key={index}>{part}</React.Fragment>));
}

export default function Reader({ book, onBackToShelf, onAskBook, target = null }) {
  const [detail, setDetail] = useState(book);
  const [chapters, setChapters] = useState([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [chapter, setChapter] = useState(null);
  const [bookLoading, setBookLoading] = useState(Boolean(book));
  const [chapterLoading, setChapterLoading] = useState(false);
  const [error, setError] = useState(null);
  const [percent, setPercent] = useState(0);
  const [bookmark, setBookmark] = useState(null);
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [prefs, setPrefs] = useState(() => readReaderPrefs());
  const contentRef = useRef(null);
  const pendingPosition = useRef(null);
  const targetLocator = target?.locator;
  const targetKeyword = target?.keyword || '';

  function updatePrefs(patch) {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      writeReaderPrefs(next);
      return next;
    });
  }

  function restoreScroll(position) {
    const element = contentRef.current;
    if (!element) return;
    const top = position?.chapterIndex === chapterIndex ? position.scrollTop : 0;
    element.scrollTop = top;
    const scrollable = element.scrollHeight - element.clientHeight;
    setPercent(scrollable > 0 ? Math.round((top / scrollable) * 100) : 100);
    pendingPosition.current = null;
  }

  function selectChapter(index, position = null) {
    if (index < 0 || index >= chapters.length) return;
    pendingPosition.current = position || { chapterIndex: index, scrollTop: 0 };
    if (index === chapterIndex) restoreScroll(pendingPosition.current);
    else setChapterIndex(index);
  }

  useEffect(() => {
    if (!book) return undefined;
    let cancelled = false;
    const saved = readReaderPosition(book.id);
    setDetail(book);
    setChapters([]);
    setChapter(null);
    setBookmark(readReaderPosition(book.id, 'bookmark'));
    setBookLoading(true);
    setError(null);
    setPercent(0);
    Promise.all([getBook(book.id), getChapters(book.id)])
      .then(([bookDetail, chapterList]) => {
        if (cancelled) return;
        const list = Array.isArray(chapterList) ? chapterList : [];
        const targetIndex = targetLocator ? list.findIndex((item) => item.locator === targetLocator) : -1;
        const savedIndex = saved && saved.chapterIndex < list.length ? saved.chapterIndex : 0;
        const initialIndex = targetIndex >= 0 ? targetIndex : savedIndex;
        pendingPosition.current = targetIndex >= 0
          ? { chapterIndex: initialIndex, scrollTop: 0 }
          : saved && saved.chapterIndex === initialIndex ? saved : { chapterIndex: 0, scrollTop: 0 };
        setDetail(bookDetail);
        setChapters(list);
        setChapterIndex(initialIndex);
        setBookLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err);
          setBookLoading(false);
        }
      });
    return () => { cancelled = true; };
  }, [book?.id, reloadKey]);

  useEffect(() => {
    if (!targetLocator || !chapters.length) return;
    const index = chapters.findIndex((item) => item.locator === targetLocator);
    if (index >= 0) selectChapter(index);
  }, [targetLocator, chapters]);

  useEffect(() => {
    if (!targetKeyword) return;
    setKeywordInput(targetKeyword);
    setKeyword(targetKeyword);
  }, [targetKeyword]);

  useEffect(() => {
    if (!book || !chapters.length) return undefined;
    let cancelled = false;
    let frame;
    setChapterLoading(true);
    setError(null);
    getChapter(book.id, chapterIndex)
      .then((data) => {
        if (cancelled) return;
        setChapter(data);
        setChapterLoading(false);
        const position = pendingPosition.current;
        writeReaderPosition(book.id, {
          chapterIndex,
          scrollTop: position?.chapterIndex === chapterIndex ? position.scrollTop : 0
        });
        frame = requestAnimationFrame(() => restoreScroll(position));
      })
      .catch((err) => {
        if (!cancelled) {
          setChapter(null);
          setError(err);
          setChapterLoading(false);
        }
      });
    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
    };
  }, [book?.id, chapterIndex, chapters, reloadKey]);

  useEffect(() => {
    if (!chapter || !keyword) return undefined;
    const frame = requestAnimationFrame(() => {
      contentRef.current?.querySelector('mark')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [chapter, keyword]);

  const content = chapter?.content || '';
  const { regex: highlightRegex, count: matchCount } = useMemo(
    () => resolveHighlightMatcher(content, keyword),
    [content, keyword]
  );

  if (!book) {
    return (
      <section className="reader-empty">
        <Icon name="book" size={38} />
        <span className="eyebrow">IMMERSIVE READER</span>
        <h2>选择一本书，开始安静阅读</h2>
        <p>从工作区书架进入后，这里会自动记忆你的章节、书签与阅读排版偏好。</p>
        <button className="primary-button" type="button" onClick={onBackToShelf}>返回书架选书</button>
      </section>
    );
  }

  const currentSummary = chapters[chapterIndex];
  const title = detail?.title || book.title;
  const workspaceName = detail?.workspaceName || book.workspaceName || '';
  const paragraphs = content.split(/\r?\n+/).filter((paragraph) => paragraph.trim());

  function handleScroll(event) {
    const element = event.currentTarget;
    const scrollable = element.scrollHeight - element.clientHeight;
    const currentPercent = scrollable > 0 ? Math.round((element.scrollTop / scrollable) * 100) : 100;
    setPercent(currentPercent);
    writeReaderPosition(book.id, { chapterIndex, scrollTop: Math.round(element.scrollTop) });
  }

  function saveBookmark() {
    const position = { chapterIndex, scrollTop: Math.round(contentRef.current?.scrollTop || 0) };
    writeReaderPosition(book.id, position, 'bookmark');
    setBookmark(position);
  }

  return (
    <div className="reader-view">
      <section className="reader-heading">
        <div>
          <button className="back-button" type="button" onClick={onBackToShelf}>← 返回书架</button>
          <div className="reader-eyebrow-row">
            <span className="eyebrow">NOW READING</span>
            {workspaceName && <span className="workspace-chip">{workspaceName}</span>}
          </div>
          <h2>{title}</h2>
          <p>{detail?.author || book.author || '未知作者'} · {String(detail?.format || book.format).toUpperCase()} · 共 {chapters.length || detail?.chapterCount || 0} 章</p>
        </div>
        <div className="reader-heading-right">
          {onAskBook && (
            <button
              className="secondary-button"
              type="button"
              onClick={() => onAskBook(detail || book)}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>AI 伴读此书</span>
            </button>
          )}
          <div className="reader-percent">
            <strong>{percent}%</strong>
            <span>当前章阅读进度</span>
          </div>
        </div>
      </section>
      <div className="reader-progress-track" aria-label={`当前章阅读进度 ${percent}%`}><span style={{ width: `${percent}%` }} /></div>

      <div className="reader-layout">
        <aside className="chapter-sidebar">
          <div className="chapter-sidebar-title"><h3>目录</h3><span>{chapters.length} 章</span></div>
          <nav className="chapter-list" aria-label="章节目录">
            {chapters.map((item, index) => (
              <button
                type="button"
                key={`${item.locator}-${index}`}
                className={index === chapterIndex ? 'chapter-link active' : 'chapter-link'}
                aria-current={index === chapterIndex ? 'true' : undefined}
                disabled={bookLoading}
                onClick={() => selectChapter(index)}
              >
                <span>{String(index + 1).padStart(2, '0')}</span>
                <span><strong>{item.title}</strong><small>{item.locator}</small></span>
              </button>
            ))}
          </nav>
          <div className="bookmark-panel">
            <button className="secondary-button" type="button" disabled={!chapter || chapterLoading} onClick={saveBookmark}>
              <Icon name="book" size={16} />保存当前书签
            </button>
            {bookmark && (
              <button className="bookmark-link" type="button" onClick={() => selectChapter(bookmark.chapterIndex, bookmark)}>
                <span>返回书签</span>
                <strong>第 {bookmark.chapterIndex + 1} 章 · {bookmark.scrollTop}px</strong>
              </button>
            )}
          </div>
        </aside>

        <section className={`reading-panel theme-${prefs.theme}`}>
          <header className="reading-toolbar">
            <div>
              <span className="chapter-locator">{chapter?.locator || currentSummary?.locator || 'LOCATOR'}</span>
              <h3>{chapter?.title || currentSummary?.title || '正在准备正文'}</h3>
            </div>
            <div className="reading-toolbar-controls">
              <div className="reader-appearance" aria-label="阅读排版设置">
                <button
                  type="button"
                  className="appearance-btn"
                  aria-label="减小字号"
                  disabled={prefs.fontSize <= 14}
                  onClick={() => updatePrefs({ fontSize: Math.max(14, prefs.fontSize - 1) })}
                >
                  A-
                </button>
                <span className="appearance-size">{prefs.fontSize}</span>
                <button
                  type="button"
                  className="appearance-btn"
                  aria-label="增大字号"
                  disabled={prefs.fontSize >= 22}
                  onClick={() => updatePrefs({ fontSize: Math.min(22, prefs.fontSize + 1) })}
                >
                  A+
                </button>
                <div className="theme-pills" role="group" aria-label="阅读背景">
                  {THEMES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={prefs.theme === item.id ? 'theme-pill active' : 'theme-pill'}
                      aria-pressed={prefs.theme === item.id}
                      onClick={() => updatePrefs({ theme: item.id })}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              <form className="reader-search" onSubmit={(event) => { event.preventDefault(); setKeyword(keywordInput.trim()); }}>
                <label>
                  <span className="sr-only">在本章查找关键词</span>
                  <input value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} placeholder="在本章查找" />
                </label>
                <button className="secondary-button" type="submit">查找</button>
              </form>
            </div>
          </header>

          {keyword && (
            <div className="reader-search-result" role="status">
              <span>{matchCount ? `找到 ${matchCount} 处“${keyword}”` : `本章未找到“${keyword}”`}</span>
              <button className="text-button" type="button" onClick={() => { setKeyword(''); setKeywordInput(''); }}>清除高亮</button>
            </div>
          )}

          {error ? (
            <div className="reader-error" role="alert">
              <Icon name="alert" size={28} />
              <h3>正文暂时无法加载</h3>
              <p>{error.message}</p>
              <button className="secondary-button" type="button" onClick={() => setReloadKey((value) => value + 1)}>重新加载</button>
            </div>
          ) : bookLoading || chapterLoading ? (
            <div className="reader-loading" role="status">正在加载章节正文…</div>
          ) : !chapters.length ? (
            <div className="reader-error">
              <Icon name="book" size={28} />
              <h3>本书没有可用章节</h3>
              <p>请返回书架重新扫描或检查文件解析结果。</p>
            </div>
          ) : (
            <div
              className="reader-content"
              ref={contentRef}
              onScroll={handleScroll}
              tabIndex={0}
              data-locator={chapter?.locator}
              style={{ '--reader-font-size': `${prefs.fontSize}px` }}
            >
              <article>
                {paragraphs.map((paragraph, index) => (
                  <p key={index}><HighlightedText text={paragraph} regex={highlightRegex} /></p>
                ))}
              </article>
              <footer className="chapter-pagination">
                <button className="secondary-button" type="button" disabled={chapterIndex === 0} onClick={() => selectChapter(chapterIndex - 1)}>上一章</button>
                <span>第 {chapterIndex + 1} / {chapters.length} 章</span>
                <button className="secondary-button" type="button" disabled={chapterIndex === chapters.length - 1} onClick={() => selectChapter(chapterIndex + 1)}>下一章</button>
              </footer>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
