import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Layers,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  createWorkspace,
  deleteBook,
  deleteWorkspace,
  getLibraryStatus,
  listBooks,
  listWorkspaces,
  scanLibrary,
  scanWorkspace,
  uploadBook
} from './api.js';
import Icon from './Icon.jsx';
import GradientText from './components/reactbits/GradientText.jsx';
import SpotlightCard from './components/reactbits/SpotlightCard.jsx';

const ERROR_GUIDES = {
  UNSUPPORTED_FORMAT: '暂不支持该格式。上传 PDF 前，请确认 PDF 插件已安装并处于 ACTIVE 状态。',
  CORRUPTED_FILE: '文件无法解析，可能已经损坏。请检查文件完整性后重试。',
  ENCRYPTED_DOCUMENT: '暂不支持加密文档，请先移除文档密码后重试。',
  EMPTY_CONTENT: '文档未提取到可索引文本（暂不支持纯图片扫描件 OCR）。'
};

const COVER_PALETTES = [
  { bg: 'linear-gradient(155deg, #33433b, #1d2722)', accent: '#cddbc8', spine: 'rgba(255,255,255,.22)' },
  { bg: 'linear-gradient(155deg, #313b4d, #1c222d)', accent: '#cfd8ea', spine: 'rgba(255,255,255,.2)' },
  { bg: 'linear-gradient(155deg, #5d3e34, #34211b)', accent: '#eed6cb', spine: 'rgba(255,255,255,.2)' },
  { bg: 'linear-gradient(155deg, #433c54, #252030)', accent: '#ddd5eb', spine: 'rgba(255,255,255,.2)' },
  { bg: 'linear-gradient(155deg, #4f4c36, #2b291d)', accent: '#e5e2c9', spine: 'rgba(255,255,255,.2)' },
  { bg: 'linear-gradient(155deg, #3b3735, #1f1d1c)', accent: '#e3ddd7', spine: 'rgba(255,255,255,.18)' }
];

const CARD_MOTION = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.24, ease: 'easeOut' }
};

function coverPaletteFor(book) {
  const seed = `${book.title || ''}:${book.workspace || 'default'}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length];
}

function formatScanTime(value) {
  if (!value) return '尚未扫描';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function workspaceOriginLabel(ws) {
  if (!ws || ws.builtin) return '内置默认';
  return ws.managed ? '文件夹导入' : '本机目录';
}

function isHiddenPath(relativePath, fileName) {
  const pathStr = String(relativePath || fileName || '');
  return pathStr.split(/[\\/]/).some((segment) => segment.startsWith('.'));
}

function flattenUploadName(file, existingNames) {
  const baseName = file.name || 'document';
  if (!existingNames.has(baseName.toLowerCase())) {
    existingNames.add(baseName.toLowerCase());
    return baseName;
  }
  const rel = String(file.webkitRelativePath || baseName).replace(/\\/g, '/');
  const segments = rel.split('/').filter(Boolean);
  const withoutRoot = segments.length > 1 ? segments.slice(1) : segments;
  const candidate = withoutRoot.join('__').replace(/\.\./g, '_');
  existingNames.add(candidate.toLowerCase());
  return candidate;
}

async function readDroppedEntries(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter(Boolean);
  if (!entries.length) {
    return { folderName: '', files: Array.from(dataTransfer?.files || []) };
  }

  const collected = [];
  let folderName = '';

  async function walkEntry(entry, prefix = '') {
    if (entry.isFile) {
      const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
      if (!file) return;
      const relPath = prefix ? `${prefix}/${file.name}` : file.name;
      Object.defineProperty(file, 'webkitRelativePath', { value: relPath, configurable: true });
      collected.push(file);
    } else if (entry.isDirectory) {
      if (!folderName && !prefix) folderName = entry.name;
      const reader = entry.createReader();
      const children = [];
      for (;;) {
        const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        if (!batch.length) break;
        children.push(...batch);
      }
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      for (const child of children) {
        await walkEntry(child, nextPrefix);
      }
    }
  }

  for (const entry of entries) {
    await walkEntry(entry);
  }
  return { folderName, files: collected };
}

function BookCard({ book, busy, onDelete, onOpen, onAskBook }) {
  const [coverFailed, setCoverFailed] = useState(false);
  const palette = useMemo(() => coverPaletteFor(book), [book.title, book.workspace]);
  const workspaceLabel = book.workspaceName || '默认工作区';

  return (
    <motion.div {...CARD_MOTION}>
      <SpotlightCard className="book-card" spotlightColor="rgba(85, 102, 82, 0.11)">
        <div
          className="book-cover"
          style={{ background: palette.bg, '--cover-accent': palette.accent, '--cover-spine': palette.spine }}
        >
          <span className="cover-ws-tag">{workspaceLabel}</span>
          <span className="cover-monogram">{(book.title || '书').slice(0, 1)}</span>
          <span className="cover-caption">BOOKMIND</span>
          {book.hasCover && !coverFailed && (
            <img
              src={`/api/books/${encodeURIComponent(book.id)}/cover`}
              alt={`《${book.title}》封面`}
              onError={() => setCoverFailed(true)}
            />
          )}
        </div>
        <div className="book-info">
          <div className="book-meta">
            <span className="workspace-chip">{workspaceLabel}</span>
            <span className="chapter-chip">{book.chapterCount} 章</span>
            <span className="format-pill">{String(book.format || '').toUpperCase()}</span>
          </div>
          <h3 title={book.title}>{book.title}</h3>
          <p>{book.author || '未知作者'}</p>
          <div className="book-actions">
            <div className="book-primary-actions">
              <button className="read-button" type="button" onClick={() => onOpen?.(book)}>阅读</button>
              {onAskBook && (
                <button
                  className="ask-book-button"
                  type="button"
                  aria-label={`向 AI 伴读提问《${book.title}》`}
                  onClick={() => onAskBook(book)}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>伴读</span>
                </button>
              )}
            </div>
            <button
              className="icon-button delete-button"
              type="button"
              aria-label={`删除《${book.title}》`}
              disabled={busy}
              onClick={() => onDelete(book)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </SpotlightCard>
    </motion.div>
  );
}

export default function Bookshelf({ onOpenBook, onAskBook, onLibraryChanged }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [activeWorkspace, setActiveWorkspace] = useState('');
  const [books, setBooks] = useState([]);
  const [status, setStatus] = useState(null);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [importProgress, setImportProgress] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState(null);
  const [diagnosticError, setDiagnosticError] = useState('');
  const [notice, setNotice] = useState('');
  const [batchWarnings, setBatchWarnings] = useState([]);
  const [showLinkForm, setShowLinkForm] = useState(false);
  const [newWsPath, setNewWsPath] = useState('');
  const [newWsName, setNewWsName] = useState('');

  const fileInput = useRef(null);
  const folderInput = useRef(null);
  const folderTargetRef = useRef('');
  const requestId = useRef(0);

  const refreshWorkspaces = useCallback(async () => {
    try {
      const result = await listWorkspaces();
      setWorkspaces(Array.isArray(result) ? result : []);
    } catch {
      // Keep previous workspace state if endpoint is temporarily unavailable.
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await getLibraryStatus());
      setDiagnosticError('');
    } catch (err) {
      setDiagnosticError(err.message);
    }
  }, []);

  const refreshBooks = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await listBooks({ workspace: activeWorkspace, query: appliedQuery });
      if (currentRequest === requestId.current) setBooks(Array.isArray(result) ? result : []);
    } catch (err) {
      if (currentRequest === requestId.current) setError(err);
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [activeWorkspace, appliedQuery]);

  useEffect(() => {
    refreshBooks();
    return () => { requestId.current += 1; };
  }, [refreshBooks]);

  useEffect(() => {
    refreshWorkspaces();
    refreshStatus();
  }, [refreshWorkspaces, refreshStatus]);

  async function refreshAll({ notify = true } = {}) {
    await Promise.all([refreshWorkspaces(), refreshBooks(), refreshStatus()]);
    if (notify) onLibraryChanged?.();
  }

  function triggerFolderPicker(targetWorkspaceId = '') {
    folderTargetRef.current = targetWorkspaceId;
    folderInput.current?.click();
  }

  async function importFileBatch(rawFiles, { folderName = '', targetWorkspaceId = '' } = {}) {
    const allFiles = Array.from(rawFiles || []).filter((file) => !isHiddenPath(file.webkitRelativePath, file.name));
    if (!allFiles.length) {
      setError(new Error('所选目录中没有可扫描的可见文件。'));
      return;
    }

    setNotice('');
    setError(null);
    setBatchWarnings([]);
    setBusy('import');

    try {
      let destinationId = targetWorkspaceId || activeWorkspace || 'default';
      let destinationName = workspaces.find((ws) => ws.id === destinationId)?.name || '默认工作区';

      const derivedFolder = folderName
        || String(allFiles[0]?.webkitRelativePath || '').split(/[\\/]/)[0]
        || '';

      if (!targetWorkspaceId && derivedFolder) {
        const created = await createWorkspace({ name: derivedFolder });
        destinationId = created?.workspace?.id || destinationId;
        destinationName = created?.workspace?.name || derivedFolder;
      }

      const usedNames = new Set();
      let imported = 0;
      const skipped = [];

      for (let i = 0; i < allFiles.length; i += 1) {
        const file = allFiles[i];
        setImportProgress({
          workspaceName: destinationName,
          current: i + 1,
          total: allFiles.length,
          fileName: file.name
        });

        if (file.size === 0) {
          skipped.push({ file: file.name, code: 'EMPTY_CONTENT', message: '空文件已跳过' });
          continue;
        }
        const safeName = flattenUploadName(file, usedNames);
        try {
          await uploadBook(file, {
            workspace: destinationId === 'default' ? '' : destinationId,
            fileName: safeName
          });
          imported += 1;
        } catch (err) {
          skipped.push({
            file: file.name,
            code: err?.code || 'UPLOAD_FAILED',
            message: ERROR_GUIDES[err?.code] || err?.message || '解析失败'
          });
        }
      }

      setBatchWarnings(skipped);
      if (imported > 0) {
        setNotice(
          skipped.length
            ? `工作区「${destinationName}」扫描完成：成功添加 ${imported} 本，隔离/跳过 ${skipped.length} 个文件。`
            : `工作区「${destinationName}」扫描完成：共添加 ${imported} 本书籍。`
        );
      } else if (skipped.length === 1) {
        const first = skipped[0];
        const singleErr = new Error(first.message);
        singleErr.code = first.code;
        setError(singleErr);
      } else {
        setError(new Error(`工作区「${destinationName}」中未能导入有效书籍，共跳过 ${skipped.length} 个文件。`));
      }

      if (destinationId && destinationId !== activeWorkspace && (derivedFolder || targetWorkspaceId)) {
        setActiveWorkspace(destinationId);
      }
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
      setImportProgress(null);
      if (folderInput.current) folderInput.current.value = '';
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function handleSingleOrMultiUpload(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (files.length > 1) {
      await importFileBatch(files, { targetWorkspaceId: activeWorkspace || 'default' });
      return;
    }
    const file = files[0];
    setNotice('');
    setError(null);
    setBatchWarnings([]);
    if (file.size === 0) {
      setError(new Error('不能上传空文件。'));
      if (fileInput.current) fileInput.current.value = '';
      return;
    }
    setBusy('upload');
    try {
      const targetWs = activeWorkspace || '';
      const created = targetWs
        ? await uploadBook(file, { workspace: targetWs })
        : await uploadBook(file);
      const wsLabel = created.workspaceName || workspaces.find((ws) => ws.id === targetWs)?.name || '默认工作区';
      setNotice(`《${created.title}》已添加到「${wsLabel}」。`);
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function handleDrop(event) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const { folderName, files } = await readDroppedEntries(event.dataTransfer);
    if (!files.length) return;
    if (folderName) {
      await importFileBatch(files, { folderName });
    } else {
      await handleSingleOrMultiUpload(files);
    }
  }

  async function handleLinkWorkspace(event) {
    event.preventDefault();
    const trimmedPath = newWsPath.trim();
    const trimmedName = newWsName.trim();
    if (!trimmedPath && !trimmedName) {
      setError(new Error('请输入本机工作区目录路径，或填写工作区名称。'));
      return;
    }
    setBusy('workspace-create');
    setError(null);
    setNotice('');
    setBatchWarnings([]);
    try {
      const result = await createWorkspace({ name: trimmedName, path: trimmedPath });
      const ws = result.workspace;
      const scan = result.scanResult;
      if (trimmedPath) {
        setNotice(
          `工作区「${ws.name}」已挂载并扫描完成：检查 ${scan.scannedCount} 个文件，已索引 ${scan.indexedCount} 本书。`
        );
      } else {
        setNotice(`已创建工作区「${ws.name}」，可直接扫描文件夹或拖入文档。`);
      }
      setNewWsPath('');
      setNewWsName('');
      setShowLinkForm(false);
      setActiveWorkspace(ws.id);
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  }

  async function handleScanAll() {
    setBusy('scan');
    setError(null);
    setNotice('');
    setBatchWarnings([]);
    try {
      const result = await scanLibrary();
      setNotice(`全部工作区扫描完成：检查 ${result.scannedCount} 个文件，已索引 ${result.indexedCount} 本书，移除 ${result.removedCount || 0} 本。`);
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  }

  async function handleScanWorkspace(ws) {
    setBusy(`scan-${ws.id}`);
    setError(null);
    setNotice('');
    setBatchWarnings([]);
    try {
      const result = await scanWorkspace(ws.id);
      setNotice(`工作区「${ws.name}」扫描完成：检查 ${result.scannedCount} 个文件，已索引 ${result.indexedCount} 本书，移除 ${result.removedCount || 0} 本。`);
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  }

  async function handleDeleteWorkspace(ws) {
    const tip = ws.managed
      ? `确定移除工作区「${ws.name}」吗？该工作区导入的书籍与检索索引将一并移除。`
      : `确定移除工作区「${ws.name}」吗？这只会取消挂载并清理书库索引，不会删除你电脑原文件夹中的文件。`;
    if (!window.confirm(tip)) return;
    setBusy(`del-ws-${ws.id}`);
    setError(null);
    setNotice('');
    try {
      await deleteWorkspace(ws.id);
      if (activeWorkspace === ws.id) setActiveWorkspace('');
      setNotice(`工作区「${ws.name}」已移除。`);
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  }

  async function handleDelete(book) {
    const ws = workspaces.find((item) => item.id === (book.workspace || 'default'));
    const extraTip = ws && !ws.managed ? '（本机原目录中的源文件不会被删除）' : '此操作会同时移除其检索索引。';
    if (!window.confirm(`确定从书架移除《${book.title}》吗？${extraTip}`)) return;
    setBusy(`delete-${book.id}`);
    setError(null);
    setNotice('');
    try {
      await deleteBook(book.id);
      setNotice(`《${book.title}》已从书架移除。`);
      await refreshAll();
    } catch (err) {
      setError(err);
    } finally {
      setBusy('');
    }
  }

  const failures = status?.failures || [];
  const hasFilters = Boolean(activeWorkspace || appliedQuery);
  const selectedWorkspaceObj = useMemo(
    () => workspaces.find((ws) => ws.id === activeWorkspace) || null,
    [workspaces, activeWorkspace]
  );

  const groupedSections = useMemo(() => {
    if (activeWorkspace) return [];
    const byWs = new Map();
    for (const book of books) {
      const wsId = book.workspace || 'default';
      if (!byWs.has(wsId)) byWs.set(wsId, []);
      byWs.get(wsId).push(book);
    }
    const ordered = [];
    const seen = new Set();
    for (const ws of workspaces) {
      const wsBooks = byWs.get(ws.id);
      if (wsBooks?.length) {
        ordered.push({ workspace: ws, books: wsBooks });
        seen.add(ws.id);
      }
    }
    for (const [wsId, wsBooks] of byWs.entries()) {
      if (!seen.has(wsId)) {
        ordered.push({
          workspace: {
            id: wsId,
            name: wsBooks[0]?.workspaceName || '默认工作区',
            builtin: wsId === 'default',
            managed: true,
            path: ''
          },
          books: wsBooks
        });
      }
    }
    return ordered;
  }, [activeWorkspace, books, workspaces]);

  const totalCount = status?.bookCount ?? books.length;
  const effectiveWorkspaces = workspaces.length
    ? workspaces
    : [{ id: 'default', name: '默认工作区', builtin: true, managed: true, bookCount: totalCount, failureCount: failures.length }];

  return (
    <div className="bookshelf-view">
      <input
        ref={folderInput}
        className="sr-only"
        type="file"
        aria-label="选择本地工作区文件夹进行扫描导入"
        multiple
        webkitdirectory=""
        directory=""
        disabled={Boolean(busy)}
        onChange={(event) => importFileBatch(event.target.files, { targetWorkspaceId: folderTargetRef.current })}
      />

      <section className="shelf-heading">
        <div className="shelf-heading-copy">
          <span className="eyebrow">PERSONAL WORKSPACES</span>
          <h2><GradientText colors={['#1c1e1a', '#5b6757', '#1c1e1a']}>个人书架</GradientText></h2>
          <p>按工作区组织本地藏书，一键扫描文件夹添加全部文档，随时阅读与跨书伴读。</p>
        </div>
        <div className="shelf-heading-actions">
          <button
            className="primary-button"
            type="button"
            disabled={Boolean(busy)}
            onClick={() => triggerFolderPicker('')}
          >
            <FolderInput size={15} aria-hidden="true" />
            <span>{busy === 'import' ? '正在扫描导入…' : '扫描本地文件夹'}</span>
          </button>
          <button
            className={`secondary-button ${showLinkForm ? 'active-outline' : ''}`}
            type="button"
            disabled={Boolean(busy)}
            onClick={() => setShowLinkForm((value) => !value)}
          >
            <FolderPlus size={15} aria-hidden="true" />
            <span>新建 / 挂载工作区</span>
          </button>
          <button
            className="secondary-button"
            type="button"
            disabled={Boolean(busy)}
            onClick={handleScanAll}
          >
            <RefreshCw size={14} className={busy === 'scan' ? 'spin' : ''} aria-hidden="true" />
            <span>{busy === 'scan' ? '正在扫描…' : '扫描书库'}</span>
          </button>
        </div>
      </section>

      {showLinkForm && (
        <motion.form
          className="workspace-drawer"
          onSubmit={handleLinkWorkspace}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          aria-label="新建或挂载本地工作区"
        >
          <div className="workspace-drawer-head">
            <div>
              <h3>新建或挂载本机工作区</h3>
              <p>填写本机目录路径可由后端直接扫描该目录全部文件；留空路径则创建一个托管工作区，方便后续拖入文档。</p>
            </div>
            <button type="button" className="icon-button close-drawer" aria-label="关闭工作区表单" onClick={() => setShowLinkForm(false)}>
              <X size={16} />
            </button>
          </div>
          <div className="workspace-drawer-fields">
            <label>
              <span>本机目录路径（可选，填写后立即递归扫描）</span>
              <input
                value={newWsPath}
                onChange={(event) => setNewWsPath(event.target.value)}
                placeholder="例如：~/Documents/课程资料 或 /Users/name/Books"
                disabled={Boolean(busy)}
              />
            </label>
            <label>
              <span>工作区名称（留空则自动取文件夹名）</span>
              <input
                value={newWsName}
                onChange={(event) => setNewWsName(event.target.value)}
                placeholder="例如：分布式课程、论文精读"
                disabled={Boolean(busy)}
              />
            </label>
            <button className="primary-button" type="submit" disabled={Boolean(busy) || (!newWsPath.trim() && !newWsName.trim())}>
              {busy === 'workspace-create' ? '正在扫描…' : (newWsPath.trim() ? '挂载并扫描全部文件' : '创建工作区')}
            </button>
          </div>
        </motion.form>
      )}

      <section className="workspace-rail" role="tablist" aria-label="按工作区分类">
        <button
          type="button"
          role="tab"
          aria-selected={activeWorkspace === ''}
          className={`workspace-pill ${activeWorkspace === '' ? 'active' : ''}`}
          onClick={() => setActiveWorkspace('')}
        >
          <Layers size={14} aria-hidden="true" />
          <span>全部工作区</span>
          <em className="pill-count">{totalCount}</em>
        </button>
        {effectiveWorkspaces.map((ws) => {
          const active = activeWorkspace === ws.id;
          return (
            <button
              key={ws.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`workspace-pill ${active ? 'active' : ''}`}
              onClick={() => setActiveWorkspace(ws.id)}
              title={ws.path || ws.name}
            >
              {ws.managed ? <FolderOpen size={14} aria-hidden="true" /> : <HardDrive size={14} aria-hidden="true" />}
              <span>{ws.name}</span>
              <em className="pill-count">{ws.bookCount ?? 0}</em>
              {ws.failureCount > 0 && <span className="pill-warn-dot" title={`${ws.failureCount} 项异常文件`} />}
            </button>
          );
        })}
      </section>

      <div className="shelf-layout">
        <section className="collection-panel" aria-label="书籍列表">
          <form className="shelf-toolbar" onSubmit={(event) => { event.preventDefault(); setAppliedQuery(query.trim()); }}>
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">搜索书名、作者或工作区</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索书名、作者或工作区"
              />
            </label>
            <button className="primary-button" type="submit">搜索</button>
            {hasFilters && (
              <button
                className="text-button"
                type="button"
                onClick={() => { setQuery(''); setAppliedQuery(''); setActiveWorkspace(''); }}
              >
                清除筛选
              </button>
            )}
          </form>

          {selectedWorkspaceObj && (
            <div className="workspace-context-bar" aria-label={`当前工作区：${selectedWorkspaceObj.name}`}>
              <div className="workspace-context-meta">
                <div className="workspace-context-title">
                  {selectedWorkspaceObj.managed ? <FolderOpen size={16} /> : <HardDrive size={16} />}
                  <strong>{selectedWorkspaceObj.name}</strong>
                  <span className="origin-badge">{workspaceOriginLabel(selectedWorkspaceObj)}</span>
                </div>
                <p>
                  {selectedWorkspaceObj.path
                    ? `路径：${selectedWorkspaceObj.path}`
                    : '浏览器文件夹导入与上传的文件将自动归入此工作区'}
                  {' · '}
                  上次扫描：{formatScanTime(selectedWorkspaceObj.lastScanAt)}
                </p>
              </div>
              <div className="workspace-context-actions">
                <button
                  type="button"
                  className="secondary-button compact"
                  disabled={Boolean(busy)}
                  onClick={() => handleScanWorkspace(selectedWorkspaceObj)}
                >
                  <RefreshCw size={13} className={busy === `scan-${selectedWorkspaceObj.id}` ? 'spin' : ''} />
                  <span>扫描此工作区</span>
                </button>
                <button
                  type="button"
                  className="secondary-button compact"
                  disabled={Boolean(busy)}
                  onClick={() => triggerFolderPicker(selectedWorkspaceObj.id)}
                >
                  <FolderInput size={13} />
                  <span>导入文件夹</span>
                </button>
                {!selectedWorkspaceObj.builtin && (
                  <button
                    type="button"
                    className="danger-ghost-button"
                    disabled={Boolean(busy)}
                    onClick={() => handleDeleteWorkspace(selectedWorkspaceObj)}
                  >
                    <Trash2 size={13} />
                    <span>移除工作区</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {importProgress && (
            <div className="import-progress" role="status">
              <div className="import-progress-head">
                <strong>正在扫描工作区「{importProgress.workspaceName}」({importProgress.current} / {importProgress.total})</strong>
                <span>{importProgress.fileName}</span>
              </div>
              <div className="import-progress-bar">
                <span style={{ width: `${Math.round((importProgress.current / importProgress.total) * 100)}%` }} />
              </div>
            </div>
          )}

          {notice && <div className="notice success" role="status"><Icon name="check" /><span>{notice}</span></div>}
          {error && (
            <div className="notice error" role="alert">
              <Icon name="alert" />
              <div>
                <strong>{error.code || '操作未完成'}</strong>
                <p>{ERROR_GUIDES[error.code] || error.message}</p>
              </div>
              <button type="button" className="text-button" onClick={refreshBooks}>重试</button>
            </div>
          )}

          {batchWarnings.length > 0 && (
            <details className="batch-warnings">
              <summary>查看本次扫描隔离 / 跳过的 {batchWarnings.length} 个文件</summary>
              <ul>
                {batchWarnings.map((item, idx) => (
                  <li key={`${item.file}-${idx}`}>
                    <span>{item.file}</span>
                    <strong>{item.code}</strong>
                    <small>{item.message}</small>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {loading ? (
            <div className="book-grid" aria-label="正在加载书籍">
              {[1, 2, 3, 4].map((item) => (
                <div className="book-card skeleton" key={item}>
                  <div className="book-cover" />
                  <div className="skeleton-lines"><span /><span /><span /></div>
                </div>
              ))}
            </div>
          ) : books.length ? (
            activeWorkspace ? (
              <div className="book-grid">
                {books.map((book) => (
                  <BookCard
                    key={book.id}
                    book={book}
                    busy={Boolean(busy)}
                    onDelete={handleDelete}
                    onOpen={onOpenBook}
                    onAskBook={onAskBook}
                  />
                ))}
              </div>
            ) : (
              <div className="workspace-groups">
                {groupedSections.map(({ workspace: ws, books: groupBooks }) => (
                  <section key={ws.id} className="workspace-group" aria-label={`工作区 ${ws.name}`}>
                    <header className="workspace-group-head">
                      <div className="workspace-group-title">
                        {ws.managed ? <FolderOpen size={15} aria-hidden="true" /> : <HardDrive size={15} aria-hidden="true" />}
                        <h3>{ws.name}</h3>
                        <span className="origin-badge">{workspaceOriginLabel(ws)}</span>
                        <span className="group-count">{groupBooks.length} 本</span>
                      </div>
                      <div className="workspace-group-actions">
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setActiveWorkspace(ws.id)}
                        >
                          仅看此区
                        </button>
                        <button
                          type="button"
                          className="icon-chip-button"
                          aria-label={`扫描工作区 ${ws.name}`}
                          disabled={Boolean(busy)}
                          onClick={() => handleScanWorkspace(ws)}
                        >
                          <RefreshCw size={12} className={busy === `scan-${ws.id}` ? 'spin' : ''} />
                          <span>扫描</span>
                        </button>
                      </div>
                    </header>
                    <div className="book-grid">
                      {groupBooks.map((book) => (
                        <BookCard
                          key={book.id}
                          book={book}
                          busy={Boolean(busy)}
                          onDelete={handleDelete}
                          onOpen={onOpenBook}
                          onAskBook={onAskBook}
                        />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )
          ) : !error && (
            <div className="empty-state">
              <Icon name="book" size={34} />
              <h3>{hasFilters ? '当前筛选下没有书籍' : '书架还是空的'}</h3>
              <p>
                {activeWorkspace && !appliedQuery
                  ? `工作区「${selectedWorkspaceObj?.name || ''}」还没有文档，扫描文件夹或拖入文档即可添加。`
                  : hasFilters
                    ? '尝试更换搜索关键词或切换到其他工作区。'
                    : '扫描本地工作区文件夹，或上传一本 TXT / PDF 文档开始阅读。'}
              </p>
              <div className="empty-state-actions">
                <button
                  className="primary-button"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => triggerFolderPicker(activeWorkspace)}
                >
                  <FolderInput size={14} />
                  <span>扫描文件夹添加文件</span>
                </button>
                {hasFilters && (
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => { setQuery(''); setAppliedQuery(''); setActiveWorkspace(''); }}
                  >
                    查看全部工作区
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        <aside className="library-sidebar">
          <section
            className={`upload-panel ${dragging ? 'dragging' : ''}`}
            onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <span className="upload-orb" aria-hidden="true"><Upload size={20} /></span>
            <h3>导入到工作区</h3>
            <p>
              拖拽<strong>整个文件夹</strong>或文档到这里
              {selectedWorkspaceObj ? `（将存入「${selectedWorkspaceObj.name}」）` : '（拖文件夹自动建工作区）'}
            </p>
            <div className="upload-panel-actions">
              <button
                className="primary-button"
                type="button"
                disabled={Boolean(busy)}
                onClick={() => triggerFolderPicker(activeWorkspace)}
              >
                <FolderInput size={14} aria-hidden="true" />
                <span>{busy === 'import' ? '正在扫描…' : '扫描文件夹'}</span>
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={Boolean(busy)}
                onClick={() => fileInput.current?.click()}
              >
                {busy === 'upload' ? '正在上传…' : '选择文档文件'}
              </button>
            </div>
            <input
              ref={fileInput}
              className="sr-only"
              type="file"
              multiple
              aria-label="选择要上传的书籍文件"
              accept=".txt,.pdf,text/plain,application/pdf"
              disabled={Boolean(busy)}
              onChange={(event) => handleSingleOrMultiUpload(event.target.files)}
            />
            <small>由已启用的格式插件自动解析，损坏或不支持文件将被安全隔离</small>
          </section>

          <section className="library-status">
            <div className="status-title">
              <h3>书库概况</h3>
              <span className={`status-dot ${failures.length ? 'warn' : ''}`} />
            </div>
            <dl>
              <div><dt>工作区</dt><dd>{effectiveWorkspaces.length} 个</dd></div>
              <div><dt>藏书</dt><dd>{totalCount} 本</dd></div>
              <div><dt>诊断</dt><dd>{failures.length ? `${failures.length} 项异常` : '正常'}</dd></div>
            </dl>
            <p>上次扫描：{formatScanTime(status?.lastScanAt)}</p>
            {diagnosticError && <p className="diagnostic-error">状态获取失败：{diagnosticError}</p>}
          </section>

          {failures.length > 0 && (
            <section className="failure-panel" aria-label="损坏文件诊断">
              <h3><Icon name="alert" />需要处理的文件</h3>
              {failures.map((failure, index) => (
                <details key={`${failure.file}-${index}`}>
                  <summary>
                    <span>{failure.file}</span>
                    <strong>{failure.errorCode}</strong>
                  </summary>
                  <p>{failure.message}</p>
                </details>
              ))}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
