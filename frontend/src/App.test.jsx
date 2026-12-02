import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import App, { extractCitationKeyword } from './App.jsx';

const CITATION = {
  refNumber: 1,
  bookId: 'book-2',
  bookTitle: 'RAG 检索手册',
  chapterIndex: 1,
  chapterTitle: '第二章 检索证据',
  locator: 'page:3',
  excerpt: '蓝鹭校验词用于验证引用定位是否正确。'
};

vi.mock('./Bookshelf.jsx', () => ({
  default: ({ onOpenBook }) => (
    <section>
      <h2>个人书架</h2>
      <button type="button" onClick={() => onOpenBook({ id: 'book-1', title: '测试书籍' })}>阅读测试书籍</button>
    </section>
  )
}));
vi.mock('./Companion.jsx', async () => {
  const { default: React } = await vi.importActual('react');
  return {
    default: ({ onOpenCitation }) => {
      const [turns, setTurns] = React.useState(0);
      return (
        <section>
          <h2>AI 伴读</h2>
          <button type="button" onClick={() => setTurns((value) => value + 1)}>记录对话</button>
          <p>已记录 {turns} 轮</p>
          <button
            type="button"
            onClick={() => onOpenCitation({
              refNumber: 1,
              bookId: 'book-2',
              bookTitle: 'RAG 检索手册',
              chapterIndex: 1,
              locator: 'page:3',
              excerpt: '蓝鹭校验词用于验证引用定位是否正确。'
            })}
          >
            打开引用
          </button>
        </section>
      );
    }
  };
});
vi.mock('./Reader.jsx', () => ({
  default: ({ book, onBackToShelf, target }) => (book
    ? (
      <section>
        <h2>正在阅读 {book.title}</h2>
        <p>定位 {target?.locator || '无'} · 关键词 {target?.keyword || '无'}</p>
        <button type="button" onClick={onBackToShelf}>测试返回书架</button>
      </section>
    )
    : <p>尚未选择书籍</p>)
}));

describe('BookMind App shell', () => {
  it('renders navigation tabs, switches views and opens a book from the shelf', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'UP', spiApiVersion: '1.0', llmConfigured: false })
    });

    render(<App />);
    expect(screen.getByText('BookMind')).toBeInTheDocument();
    expect(await screen.findByText('UP')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '个人书架' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'AI 伴读' }));
    expect(screen.getByRole('heading', { name: 'AI 伴读' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '插件管理' }));
    expect(screen.getByText(/扩展插件管理/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '书架' }));
    expect(screen.getByRole('heading', { name: '个人书架' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '阅读测试书籍' }));
    expect(screen.getByRole('heading', { name: '正在阅读 测试书籍' })).toBeInTheDocument();
    expect(screen.getByText('定位 无 · 关键词 无')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '阅读器' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: '测试返回书架' }));
    expect(screen.getByRole('heading', { name: '个人书架' })).toBeInTheDocument();
  });

  it('opens the cited book in the reader with locator and highlight keyword', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'AI 伴读' }));
    fireEvent.click(screen.getByRole('button', { name: '打开引用' }));

    expect(screen.getByRole('heading', { name: '正在阅读 RAG 检索手册' })).toBeInTheDocument();
    expect(screen.getByText(`定位 ${CITATION.locator} · 关键词 ${CITATION.excerpt}`)).toBeInTheDocument();
  });

  it('extracts clean highlight keywords from explicit search queries and Lucene <mark> tags', () => {
    expect(extractCitationKeyword({ searchKeyword: '蓝鹭', rawExcerpt: '很长一段文本' })).toBe('蓝鹭');
    expect(extractCitationKeyword({
      searchKeyword: '寿司',
      rawExcerpt: 'In traditional Tokyo Edomae sushi, precision begins with shari.'
    })).toBe('In traditional Tokyo Edo');
    expect(extractCitationKeyword({ rawExcerpt: '搜索“<mark>蓝</mark><mark>鹭</mark>校验词”来验证' })).toBe('蓝鹭');
    expect(extractCitationKeyword({ excerpt: '第一行标题\n第二行内容' })).toBe('第一行标题');
  });

  it('keeps the companion conversation mounted while jumping to a citation', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'AI 伴读' }));
    fireEvent.click(screen.getByRole('button', { name: '记录对话' }));
    fireEvent.click(screen.getByRole('button', { name: '记录对话' }));
    expect(screen.getByText('已记录 2 轮')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '打开引用' }));
    expect(screen.getByRole('heading', { name: '正在阅读 RAG 检索手册' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI 伴读' }));
    expect(screen.getByText('已记录 2 轮')).toBeInTheDocument();
  });
});
