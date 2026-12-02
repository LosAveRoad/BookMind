import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Companion from './Companion.jsx';
import { ApiError, askRagStream, listBooks, searchRag } from './api.js';

vi.mock('./api.js', async () => {
  const actual = await vi.importActual('./api.js');
  return {
    ApiError: actual.ApiError,
    askRagStream: vi.fn(),
    searchRag: vi.fn(),
    listBooks: vi.fn()
  };
});

const CITATION = {
  refNumber: 1,
  bookId: 'book-1',
  bookTitle: 'RAG 检索手册',
  chapterIndex: 1,
  chapterTitle: '第二章 检索证据',
  locator: 'page:3',
  excerpt: '蓝鹭校验词用于验证引用定位是否正确。',
  score: 8.2
};

const HIT = {
  chunkId: 'c1',
  bookId: 'book-1',
  bookTitle: 'RAG 检索手册',
  chapterIndex: 1,
  chapterTitle: '第二章 检索证据',
  locator: 'page:3',
  snippet: '搜索“<mark>蓝</mark><mark>鹭</mark>校验词”验证引用定位。',
  score: 6.1
};

describe('Companion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listBooks.mockResolvedValue([
      { id: 'book-1', title: 'RAG 检索手册', workspace: 'default', workspaceName: '默认工作区' },
      { id: 'book-2', title: '分布式讲义', workspace: 'ws-course', workspaceName: '课程工作区' }
    ]);
    askRagStream.mockImplementation(async (payload, handlers) => {
      handlers?.onCitations?.([CITATION]);
      handlers?.onDelta?.('根据书中第 3 页的定义 [1]，');
      handlers?.onDelta?.('检索增强生成先召回原文再生成回答。');
      handlers?.onDone?.('gpt-4o-mini');
      return { model: 'gpt-4o-mini' };
    });
  });

  async function ask(value = '什么是 RAG？') {
    fireEvent.change(screen.getByPlaceholderText('向伴读提问，回答会标注原文引用'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '提问' }));
  }

  it('streams the answer and keeps model output separate from local evidence', async () => {
    render(<Companion onOpenCitation={vi.fn()} />);
    await ask();

    const chat = screen.getByRole('log', { name: '伴读对话' });
    const answer = await within(chat).findByText(/检索增强生成先召回原文再生成回答。/);
    expect(answer).toBeInTheDocument();
    expect(within(chat).queryByText('蓝鹭校验词用于验证引用定位是否正确。')).not.toBeInTheDocument();

    const evidence = screen.getByRole('complementary', { name: '本地原文证据' });
    expect(within(evidence).getByText('RAG 检索手册')).toBeInTheDocument();
    expect(within(evidence).getByText('蓝鹭校验词用于验证引用定位是否正确。')).toBeInTheDocument();
    expect(within(evidence).getByText(/不是模型生成内容/)).toBeInTheDocument();
    expect(within(chat).getByText('模型：gpt-4o-mini')).toBeInTheDocument();
    expect(askRagStream).toHaveBeenCalledWith(
      expect.objectContaining({ question: '什么是 RAG？', topK: 5, history: [] }),
      expect.objectContaining({ onCitations: expect.any(Function) })
    );
  });

  it('jumps to the reader from an inline [1] marker or an evidence card and supports clearing chat', async () => {
    const onOpenCitation = vi.fn();
    render(<Companion onOpenCitation={onOpenCitation} />);
    await ask();
    const chat = screen.getByRole('log', { name: '伴读对话' });

    fireEvent.click(await within(chat).findByRole('button', { name: '[1]' }));
    expect(onOpenCitation).toHaveBeenCalledWith(CITATION);

    const evidence = screen.getByRole('complementary', { name: '本地原文证据' });
    fireEvent.click(within(evidence).getAllByRole('button', { name: '在阅读器中定位' })[0]);
    expect(onOpenCitation).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '清空对话' }));
    expect(screen.getByText('从一本书的疑问开始')).toBeInTheDocument();
  });

  it('sends prior turns as multi-turn history', async () => {
    render(<Companion onOpenCitation={vi.fn()} />);
    await ask('第一个问题');
    await screen.findByText(/检索增强生成先召回原文再生成回答。/);
    await ask('第二个问题');

    await waitFor(() => expect(askRagStream).toHaveBeenCalledTimes(2));
    expect(askRagStream.mock.calls[1][0].history).toEqual([
      { role: 'user', content: '第一个问题' },
      { role: 'assistant', content: '根据书中第 3 页的定义 [1]，检索增强生成先召回原文再生成回答。' }
    ]);
  });

  it('explains LLM_NOT_CONFIGURED while keeping local search available', async () => {
    askRagStream.mockRejectedValue(new ApiError('LLM not configured', 'LLM_NOT_CONFIGURED', 503));
    render(<Companion onOpenCitation={vi.fn()} />);
    await ask();

    expect((await screen.findAllByText(/BOOKMIND_LLM_API_KEY/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('LLM_NOT_CONFIGURED').length).toBeGreaterThan(0);
    expect(screen.getByText(/本地检索与阅读仍然可用/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('向伴读提问，回答会标注原文引用')).toBeEnabled();
  });

  it('renders Lucene <mark> snippets as real highlight elements and passes searchKeyword on jump', async () => {
    searchRag.mockResolvedValue([HIT]);
    const onOpenCitation = vi.fn();
    const { container } = render(<Companion onOpenCitation={onOpenCitation} />);
    fireEvent.click(screen.getByRole('tab', { name: '原文检索' }));
    fireEvent.change(screen.getByPlaceholderText('本地检索原文，例如：蓝鹭校验词'), { target: { value: '蓝鹭' } });
    fireEvent.click(screen.getByRole('button', { name: '检索' }));

    await waitFor(() => expect(searchRag).toHaveBeenCalledWith({ query: '蓝鹭', bookId: '', topK: 5 }));
    await waitFor(() => expect(container.querySelectorAll('mark.excerpt-mark').length).toBeGreaterThan(0));
    expect(screen.queryByText(/<mark>/)).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: '在阅读器中定位' })[0]);
    expect(onOpenCitation).toHaveBeenCalledWith(expect.objectContaining({
      bookId: 'book-1',
      locator: 'page:3',
      searchKeyword: '蓝鹭',
      excerpt: '搜索“蓝鹭校验词”验证引用定位。'
    }));
    expect(askRagStream).not.toHaveBeenCalled();
  });

  it('fills the composer from a starter chip on the empty state', async () => {
    render(<Companion onOpenCitation={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'RAG 为什么要强制引用原文？' }));

    expect(screen.getByPlaceholderText('向伴读提问，回答会标注原文引用')).toHaveValue('RAG 为什么要强制引用原文？');
    expect(screen.getByRole('button', { name: '提问' })).toBeEnabled();
  });

  it('groups scope options by workspace and scopes questions to the selected book', async () => {
    const { container } = render(<Companion onOpenCitation={vi.fn()} />);
    await waitFor(() => expect(container.querySelectorAll('optgroup')).toHaveLength(2));

    fireEvent.change(screen.getByLabelText('检索范围'), { target: { value: 'book-2' } });
    await ask('这本书讲了什么？');

    await waitFor(() => expect(askRagStream).toHaveBeenCalled());
    expect(askRagStream.mock.calls[0][0].bookId).toBe('book-2');
  });
});
