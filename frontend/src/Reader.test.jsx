import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Reader from './Reader.jsx';
import { getBook, getChapter, getChapters } from './api.js';

vi.mock('./api.js', () => ({
  getBook: vi.fn(),
  getChapters: vi.fn(),
  getChapter: vi.fn()
}));

const BOOK = { id: 'book-1', title: '测试书籍', author: '作者', format: 'txt', chapterCount: 3 };
const CHAPTERS = [
  { index: 0, title: '第一章 起点', locator: 'chapter:1' },
  { index: 1, title: '第二章 深入', locator: 'chapter:2' },
  { index: 2, title: '第三章 结尾', locator: 'chapter:3' }
];
const CHAPTER_TEXT = [
  '第一段 Alpha beta alpha。\n\n第二段普通正文。',
  '定位关键词 r+[1]，再次出现 r+[1]。',
  '第三章内容'
];

describe('Reader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    global.requestAnimationFrame = vi.fn((callback) => { callback(); return 1; });
    global.cancelAnimationFrame = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    getBook.mockResolvedValue(BOOK);
    getChapters.mockResolvedValue(CHAPTERS);
    getChapter.mockImplementation((id, index) => Promise.resolve({
      ...CHAPTERS[index],
      content: CHAPTER_TEXT[index]
    }));
  });

  it('loads book details, chapters and the initial chapter body', async () => {
    render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);

    expect(await screen.findByText('第一段 Alpha beta alpha。')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '第一章 起点' })).toBeInTheDocument();
    expect(screen.getByText('作者 · TXT · 共 3 章')).toBeInTheDocument();
    expect(getBook).toHaveBeenCalledWith('book-1');
    expect(getChapters).toHaveBeenCalledWith('book-1');
    expect(getChapter).toHaveBeenCalledWith('book-1', 0);
    expect(screen.getByRole('button', { name: '上一章' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '下一章' })).toBeEnabled();
  });

  it('switches chapters from the table of contents and remembers the chapter', async () => {
    render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);
    await screen.findByText('第一段 Alpha beta alpha。');
    const navigation = screen.getByRole('navigation', { name: '章节目录' });

    fireEvent.click(within(navigation).getByRole('button', { name: /第二章 深入/ }));

    expect(await screen.findByText(/定位关键词/)).toBeInTheDocument();
    expect(screen.queryByText('第一段 Alpha beta alpha。')).not.toBeInTheDocument();
    expect(getChapter).toHaveBeenLastCalledWith('book-1', 1);
    expect(JSON.parse(localStorage.getItem('bookmind:reader:progress:book-1'))).toEqual({ chapterIndex: 1, scrollTop: 0 });
  });

  it('persists scroll progress and updates the progress indicator', async () => {
    render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);
    await screen.findByText('第一段 Alpha beta alpha。');
    const content = document.querySelector('.reader-content');
    Object.defineProperties(content, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 }
    });
    content.scrollTop = 400;

    fireEvent.scroll(content);

    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(document.querySelector('.reader-progress-track span')).toHaveStyle({ width: '50%' });
    expect(JSON.parse(localStorage.getItem('bookmind:reader:progress:book-1'))).toEqual({ chapterIndex: 0, scrollTop: 400 });
  });

  it('restores the saved chapter and scroll position', async () => {
    localStorage.setItem('bookmind:reader:progress:book-1', JSON.stringify({ chapterIndex: 1, scrollTop: 240 }));

    render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);

    expect(await screen.findByText(/定位关键词/)).toBeInTheDocument();
    expect(getChapter).toHaveBeenCalledWith('book-1', 1);
    expect(document.querySelector('.reader-content').scrollTop).toBe(240);
  });

  it('saves a bookmark and returns to it after reading another chapter', async () => {
    render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);
    await screen.findByText('第一段 Alpha beta alpha。');
    document.querySelector('.reader-content').scrollTop = 120;
    fireEvent.click(screen.getByRole('button', { name: '保存当前书签' }));

    expect(JSON.parse(localStorage.getItem('bookmind:reader:bookmark:book-1'))).toEqual({ chapterIndex: 0, scrollTop: 120 });
    const navigation = screen.getByRole('navigation', { name: '章节目录' });
    fireEvent.click(within(navigation).getByRole('button', { name: /第二章 深入/ }));
    await screen.findByText(/定位关键词/);
    fireEvent.click(screen.getByRole('button', { name: /返回书签/ }));

    expect(await screen.findByText('第一段 Alpha beta alpha。')).toBeInTheDocument();
    expect(document.querySelector('.reader-content').scrollTop).toBe(120);
  });

  it('opens a locator target and highlights literal keywords safely', async () => {
    render(<Reader book={BOOK} onBackToShelf={vi.fn()} target={{ locator: 'chapter:2', keyword: 'r+[1]' }} />);

    const matches = await screen.findAllByText('r+[1]');
    expect(matches).toHaveLength(2);
    expect(matches.every((element) => element.tagName === 'MARK')).toBe(true);
    expect(screen.getByText('找到 2 处“r+[1]”')).toBeInTheDocument();
    expect(getChapter).toHaveBeenCalledWith('book-1', 1);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('searches the current chapter case-insensitively and clears highlights', async () => {
    const { container } = render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);
    await screen.findByText('第一段 Alpha beta alpha。');
    fireEvent.change(screen.getByPlaceholderText('在本章查找'), { target: { value: 'alpha' } });
    fireEvent.click(screen.getByRole('button', { name: '查找' }));

    await waitFor(() => expect(container.querySelectorAll('mark')).toHaveLength(2));
    expect(screen.getByText('找到 2 处“alpha”')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除高亮' }));
    expect(container.querySelectorAll('mark')).toHaveLength(0);
  });

  it('shows a useful chapter error state', async () => {
    getChapter.mockRejectedValueOnce(new Error('正文接口不可用'));
    render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('正文接口不可用');
    expect(screen.getByRole('button', { name: '重新加载' })).toBeInTheDocument();
  });

  it('persists reader font size and theme preferences', async () => {
    const { container } = render(<Reader book={BOOK} onBackToShelf={vi.fn()} />);
    await screen.findByText('第一段 Alpha beta alpha。');

    fireEvent.click(screen.getByRole('button', { name: '增大字号' }));
    fireEvent.click(screen.getByRole('button', { name: '夜读' }));

    expect(container.querySelector('.reading-panel')).toHaveClass('theme-night');
    expect(JSON.parse(localStorage.getItem('bookmind:reader:prefs'))).toEqual({ fontSize: 17, theme: 'night' });
  });
});
