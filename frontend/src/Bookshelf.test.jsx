import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Bookshelf from './Bookshelf.jsx';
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

vi.mock('./api.js', () => ({
  listWorkspaces: vi.fn(),
  createWorkspace: vi.fn(),
  scanWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  listBooks: vi.fn(),
  uploadBook: vi.fn(),
  deleteBook: vi.fn(),
  scanLibrary: vi.fn(),
  getLibraryStatus: vi.fn()
}));

const DEFAULT_WS = {
  id: 'default',
  name: '默认工作区',
  path: '/books',
  managed: true,
  builtin: true,
  bookCount: 1,
  failureCount: 0,
  lastScanAt: '2026-12-01T08:00:00Z'
};

const COURSE_WS = {
  id: 'ws-course',
  name: '分布式课程',
  path: '/Users/demo/Course',
  managed: false,
  builtin: false,
  bookCount: 1,
  failureCount: 0,
  lastScanAt: '2026-12-02T08:00:00Z'
};

const BOOK = {
  id: 'book-1',
  title: '分布式系统导论',
  author: '王五',
  format: 'txt',
  chapterCount: 12,
  hasCover: false,
  workspace: 'default',
  workspaceName: '默认工作区'
};

const COURSE_BOOK = {
  id: 'book-2',
  title: 'Raft 论文精读',
  author: 'Ongaro',
  format: 'pdf',
  chapterCount: 6,
  hasCover: false,
  workspace: 'ws-course',
  workspaceName: '分布式课程'
};

const EMPTY_STATUS = { bookCount: 0, lastScanAt: null, failures: [] };

describe('Bookshelf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listWorkspaces.mockResolvedValue([DEFAULT_WS]);
    listBooks.mockResolvedValue([]);
    getLibraryStatus.mockResolvedValue(EMPTY_STATUS);
    window.confirm = vi.fn(() => true);
  });

  it('groups books by workspace without format dropdown and displays diagnostics', async () => {
    listWorkspaces.mockResolvedValue([DEFAULT_WS, COURSE_WS]);
    listBooks.mockResolvedValue([BOOK, COURSE_BOOK]);
    getLibraryStatus.mockResolvedValue({
      bookCount: 2,
      lastScanAt: '2026-11-27T08:00:00Z',
      failures: [{ file: 'broken.pdf', errorCode: 'CORRUPTED_FILE', message: '文件头无效' }]
    });
    render(<Bookshelf />);

    expect(await screen.findByRole('heading', { name: BOOK.title })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: COURSE_BOOK.title })).toBeInTheDocument();
    expect(screen.queryByLabelText('按格式筛选')).not.toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: '按工作区分类' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '工作区 默认工作区' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '工作区 分布式课程' })).toBeInTheDocument();
    expect(screen.getByText('2 本')).toBeInTheDocument();
    expect(screen.getByText('broken.pdf')).toBeInTheDocument();
    expect(screen.getByText('CORRUPTED_FILE')).toBeInTheDocument();
  });

  it('opens the selected book in the reader or jumps to AI companion', async () => {
    listBooks.mockResolvedValue([BOOK]);
    const onOpenBook = vi.fn();
    const onAskBook = vi.fn();
    render(<Bookshelf onOpenBook={onOpenBook} onAskBook={onAskBook} />);

    fireEvent.click(await screen.findByRole('button', { name: '阅读', exact: true }));
    expect(onOpenBook).toHaveBeenCalledWith(BOOK);

    fireEvent.click(screen.getByRole('button', { name: `向 AI 伴读提问《${BOOK.title}》` }));
    expect(onAskBook).toHaveBeenCalledWith(BOOK);
  });

  it('filters books by workspace tab and keyword query', async () => {
    listWorkspaces.mockResolvedValue([DEFAULT_WS, COURSE_WS]);
    render(<Bookshelf />);
    await waitFor(() => expect(listBooks).toHaveBeenCalled());

    const rail = screen.getByRole('tablist', { name: '按工作区分类' });
    fireEvent.click(within(rail).getByRole('tab', { name: /分布式课程/ }));
    await waitFor(() => expect(listBooks).toHaveBeenLastCalledWith({ workspace: 'ws-course', query: '' }));

    fireEvent.change(screen.getByPlaceholderText('搜索书名、作者或工作区'), { target: { value: ' Raft ' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => expect(listBooks).toHaveBeenLastCalledWith({ workspace: 'ws-course', query: 'Raft' }));

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    await waitFor(() => expect(listBooks).toHaveBeenLastCalledWith({ workspace: '', query: '' }));
  });

  it('links a local directory workspace and automatically scans it', async () => {
    createWorkspace.mockResolvedValue({
      workspace: COURSE_WS,
      scanResult: { scannedCount: 3, indexedCount: 2, removedCount: 0, failures: [] }
    });
    listWorkspaces.mockResolvedValueOnce([DEFAULT_WS]).mockResolvedValue([DEFAULT_WS, COURSE_WS]);

    render(<Bookshelf />);
    await screen.findByText('书架还是空的');

    fireEvent.click(screen.getByRole('button', { name: '新建 / 挂载工作区' }));
    fireEvent.change(screen.getByPlaceholderText(/~\/Documents\/课程资料/), { target: { value: '/Users/demo/Course' } });
    fireEvent.change(screen.getByPlaceholderText(/分布式课程/), { target: { value: '分布式课程' } });
    fireEvent.click(screen.getByRole('button', { name: '挂载并扫描全部文件' }));

    expect(await screen.findByText(/工作区「分布式课程」已挂载并扫描完成：检查 3 个文件，已索引 2 本书/)).toBeInTheDocument();
    expect(createWorkspace).toHaveBeenCalledWith({ name: '分布式课程', path: '/Users/demo/Course' });
  });

  it('scans a picked folder into a workspace and isolates unsupported files cleanly', async () => {
    const importedWs = { id: 'ws-papers', name: '论文合集', path: '', managed: true, builtin: false, bookCount: 1, failureCount: 0 };
    createWorkspace.mockResolvedValue({ workspace: importedWs, scanResult: { scannedCount: 0, indexedCount: 0, removedCount: 0, failures: [] } });
    uploadBook
      .mockResolvedValueOnce({ ...BOOK, workspace: 'ws-papers', workspaceName: '论文合集' })
      .mockRejectedValueOnce({ code: 'UNSUPPORTED_FORMAT', message: 'Unsupported epub' });

    render(<Bookshelf />);
    await screen.findByText('书架还是空的');

    const txtFile = new File(['第一章 内容'], 'paper.txt', { type: 'text/plain' });
    Object.defineProperty(txtFile, 'webkitRelativePath', { value: '论文合集/paper.txt' });
    const badFile = new File(['raw'], 'extra.epub');
    Object.defineProperty(badFile, 'webkitRelativePath', { value: '论文合集/extra.epub' });
    const hiddenFile = new File(['mac'], '.DS_Store');
    Object.defineProperty(hiddenFile, 'webkitRelativePath', { value: '论文合集/.DS_Store' });

    fireEvent.change(screen.getByLabelText('选择本地工作区文件夹进行扫描导入'), {
      target: { files: [txtFile, badFile, hiddenFile] }
    });

    expect(await screen.findByText('工作区「论文合集」扫描完成：成功添加 1 本，隔离/跳过 1 个文件。')).toBeInTheDocument();
    expect(createWorkspace).toHaveBeenCalledWith({ name: '论文合集' });
    expect(uploadBook).toHaveBeenCalledTimes(2);
    expect(uploadBook).toHaveBeenNthCalledWith(1, txtFile, { workspace: 'ws-papers', fileName: 'paper.txt' });
    expect(screen.getByText(/查看本次扫描隔离 \/ 跳过的 1 个文件/)).toBeInTheDocument();
  });

  it('scans a single workspace and safely deletes a custom workspace', async () => {
    listWorkspaces.mockResolvedValue([DEFAULT_WS, COURSE_WS]);
    listBooks.mockResolvedValue([COURSE_BOOK]);
    scanWorkspace.mockResolvedValue({ scannedCount: 2, indexedCount: 1, removedCount: 0, failures: [] });
    deleteWorkspace.mockResolvedValue(null);

    render(<Bookshelf />);
    const rail = await screen.findByRole('tablist', { name: '按工作区分类' });
    fireEvent.click(within(rail).getByRole('tab', { name: /分布式课程/ }));

    fireEvent.click(await screen.findByRole('button', { name: '扫描此工作区' }));
    expect(await screen.findByText(/工作区「分布式课程」扫描完成：检查 2 个文件/)).toBeInTheDocument();
    expect(scanWorkspace).toHaveBeenCalledWith('ws-course');

    fireEvent.click(screen.getByRole('button', { name: '移除工作区' }));
    await waitFor(() => expect(deleteWorkspace).toHaveBeenCalledWith('ws-course'));
    expect(await screen.findByText('工作区「分布式课程」已移除。')).toBeInTheDocument();
  });

  it('uploads a single file, handles plugin errors, deletes books and scans all workspaces', async () => {
    listBooks.mockResolvedValueOnce([]).mockResolvedValue([BOOK]);
    uploadBook.mockResolvedValueOnce(BOOK);
    render(<Bookshelf />);
    await screen.findByText('书架还是空的');

    const file = new File(['第一章 内容'], 'demo.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('选择要上传的书籍文件'), { target: { files: [file] } });
    expect(await screen.findByText('《分布式系统导论》已添加到「默认工作区」。')).toBeInTheDocument();
    expect(uploadBook).toHaveBeenCalledWith(file);

    uploadBook.mockRejectedValueOnce({ code: 'UNSUPPORTED_FORMAT', message: 'PDF plugin unavailable' });
    const pdfFile = new File(['%PDF-1.4'], 'demo.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('选择要上传的书籍文件'), { target: { files: [pdfFile] } });
    expect(await screen.findByText(/请确认 PDF 插件已安装并处于 ACTIVE 状态/)).toBeInTheDocument();

    deleteBook.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole('button', { name: '删除《分布式系统导论》' }));
    await waitFor(() => expect(deleteBook).toHaveBeenCalledWith('book-1'));

    scanLibrary.mockResolvedValueOnce({ scannedCount: 3, indexedCount: 2, removedCount: 1, failures: [] });
    fireEvent.click(screen.getByRole('button', { name: '扫描书库' }));
    expect(await screen.findByText('全部工作区扫描完成：检查 3 个文件，已索引 2 本书，移除 1 本。')).toBeInTheDocument();
  });
});
