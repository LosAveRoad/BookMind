import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MarkdownAnswer from './MarkdownAnswer.jsx';

const CITATIONS = [
  {
    refNumber: 1,
    bookId: 'book-1',
    bookTitle: 'RAG 检索手册',
    chapterIndex: 1,
    chapterTitle: '第二章 检索证据',
    locator: 'page:3',
    excerpt: '检索增强生成先召回原文再生成回答。'
  },
  {
    refNumber: 2,
    bookId: 'book-2',
    bookTitle: '分布式讲义',
    chapterIndex: 2,
    chapterTitle: '第三章 一致性',
    locator: 'section:3.2',
    excerpt: 'Raft 通过多数派投票保证领导者唯一。'
  }
];

describe('MarkdownAnswer', () => {
  it('renders headings h1-h4, paragraphs, soft line breaks, and horizontal rules', () => {
    const markdown = [
      '# 一级标题',
      '## 二级标题',
      '### 三级标题',
      '#### 四级标题',
      '',
      '第一行正文',
      '第二行软换行',
      '',
      '---',
      '',
      '#notAHeading 保留普通段落'
    ].join('\n');

    const { container } = render(<MarkdownAnswer content={markdown} />);

    expect(screen.getByRole('heading', { level: 1, name: '一级标题' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '二级标题' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '三级标题' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 4, name: '四级标题' })).toBeInTheDocument();

    const paragraphs = container.querySelectorAll('p');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].querySelector('br')).toBeInTheDocument();
    expect(paragraphs[0].textContent).toBe('第一行正文第二行软换行');
    expect(paragraphs[1].textContent).toBe('#notAHeading 保留普通段落');
    expect(container.querySelector('hr')).toBeInTheDocument();
  });

  it('renders unordered lists, ordered lists, and nested sublists', () => {
    const markdown = [
      '- 苹果',
      '* 香蕉',
      '+ 柑橘',
      '',
      '1. 检索阶段',
      '   - BM25 关键词召回',
      '   - 语义向量召回',
      '2. 生成阶段'
    ].join('\n');

    const { container } = render(<MarkdownAnswer content={markdown} />);

    const topUl = container.querySelector(':scope > ul');
    expect(topUl).toBeInTheDocument();
    expect(topUl.querySelectorAll(':scope > li')).toHaveLength(3);

    const ol = container.querySelector('ol');
    expect(ol).toBeInTheDocument();
    const olItems = ol.querySelectorAll(':scope > li');
    expect(olItems).toHaveLength(2);
    const nestedUl = olItems[0].querySelector('ul');
    expect(nestedUl).toBeInTheDocument();
    expect(nestedUl.querySelectorAll('li')).toHaveLength(2);
    expect(nestedUl.textContent).toContain('BM25 关键词召回');
    expect(nestedUl.textContent).toContain('语义向量召回');
  });

  it('preserves ordered list start numbers when starting above 1', () => {
    const { container } = render(<MarkdownAnswer content={'3. 第三步\n4. 第四步'} />);
    const ol = container.querySelector('ol');
    expect(ol).toHaveAttribute('start', '3');
    expect(ol.querySelectorAll('li')).toHaveLength(2);
  });

  it('renders blockquotes including nested paragraphs and formatting', () => {
    const markdown = [
      '> 原文核心观点：**检索先行** [1]',
      '>',
      '> 第二段引用补充说明'
    ].join('\n');

    const onOpenCitation = vi.fn();
    const { container } = render(
      <MarkdownAnswer content={markdown} citations={CITATIONS} onOpenCitation={onOpenCitation} />
    );

    const quote = container.querySelector('blockquote');
    expect(quote).toBeInTheDocument();
    expect(quote.querySelectorAll('p')).toHaveLength(2);
    expect(quote.querySelector('strong').textContent).toBe('检索先行');

    const refBtn = screen.getByRole('button', { name: '[1]' });
    fireEvent.click(refBtn);
    expect(onOpenCitation).toHaveBeenCalledWith(CITATIONS[0]);
  });

  it('renders closed and unclosed fenced code blocks with language pill header and literal content', () => {
    const closed = [
      '示例代码：',
      '```python',
      'items = ["a", "b"]',
      'print(items[1])  # **not bold**',
      '```'
    ].join('\n');

    const { container, rerender } = render(
      <MarkdownAnswer content={closed} citations={CITATIONS} onOpenCitation={vi.fn()} />
    );

    const codeBlock = container.querySelector('.md-code-block');
    expect(codeBlock).toBeInTheDocument();
    expect(codeBlock.querySelector('.md-code-lang').textContent).toBe('python');
    expect(codeBlock.querySelector('pre code').textContent).toBe(
      'items = ["a", "b"]\nprint(items[1])  # **not bold**'
    );
    expect(codeBlock.querySelector('button.answer-ref')).toBeNull();
    expect(codeBlock.querySelector('strong')).toBeNull();

    // Unclosed fenced code block mid-SSE streaming
    const streamingCode = '```java\npublic class BookMind {\n  int x = arr[1];';
    rerender(
      <MarkdownAnswer
        content={streamingCode}
        citations={CITATIONS}
        streaming
        onOpenCitation={vi.fn()}
      />
    );

    const liveBlock = container.querySelector('.md-code-block');
    expect(liveBlock).toBeInTheDocument();
    expect(liveBlock.querySelector('.md-code-lang').textContent).toBe('java');
    expect(liveBlock.querySelector('pre code').textContent).toBe(
      'public class BookMind {\n  int x = arr[1];'
    );
    expect(liveBlock.querySelector('pre code .stream-caret')).toBeInTheDocument();
  });

  it('renders inline code, bold, italic, bold-italic, strikethrough, and safe links without breaking snake_case or math', () => {
    const markdown = [
      '使用 `arr[1] = **raw**` 处理 **粗体**、*斜体*、***粗斜体*** 和 ~~删除线~~。',
      '保留 snake_case_var 和 2 * 3 * 4，以及 [官方文档](https://example.com/docs)。'
    ].join('\n');

    const { container } = render(
      <MarkdownAnswer content={markdown} citations={CITATIONS} onOpenCitation={vi.fn()} />
    );

    expect(container.querySelector('code').textContent).toBe('arr[1] = **raw**');
    expect(container.querySelector('button.answer-ref')).toBeNull();
    expect(container.querySelector('strong').textContent).toBe('粗体');
    const ems = container.querySelectorAll('em');
    expect(ems[0].textContent).toBe('斜体');
    expect(container.querySelector('strong > em').textContent).toBe('粗斜体');
    expect(container.querySelector('del').textContent).toBe('删除线');
    expect(container.textContent).toContain('snake_case_var');
    expect(container.textContent).toContain('2 * 3 * 4');

    const link = screen.getByRole('link', { name: '官方文档' });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('renders GFM tables with alignment, escaped pipes, inline formatting, and citations', () => {
    const markdown = [
      '| 机制 | 特点 | 来源 |',
      '| :--- | :---: | ---: |',
      '| **BM25** | 词法打分 `k1\\|b` 与 a\\|b | [1] |',
      '| *Raft* | 多数派共识 | 见 [2] |'
    ].join('\n');

    const onOpenCitation = vi.fn();
    const { container } = render(
      <MarkdownAnswer content={markdown} citations={CITATIONS} onOpenCitation={onOpenCitation} />
    );

    expect(container.querySelector('.md-table-wrap')).toBeInTheDocument();
    const headers = container.querySelectorAll('thead th');
    expect(headers).toHaveLength(3);
    expect(headers[0]).toHaveStyle({ textAlign: 'left' });
    expect(headers[1]).toHaveStyle({ textAlign: 'center' });
    expect(headers[2]).toHaveStyle({ textAlign: 'right' });

    const rows = container.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('strong').textContent).toBe('BM25');
    expect(rows[0].querySelector('code').textContent).toBe('k1|b');
    expect(rows[0].querySelectorAll('td')[1].textContent).toContain('a|b');
    expect(rows[1].querySelector('em').textContent).toBe('Raft');

    fireEvent.click(screen.getByRole('button', { name: '[1]' }));
    fireEvent.click(screen.getByRole('button', { name: '[2]' }));
    expect(onOpenCitation).toHaveBeenNthCalledWith(1, CITATIONS[0]);
    expect(onOpenCitation).toHaveBeenNthCalledWith(2, CITATIONS[1]);
  });

  it('handles partial streaming tables and empty content cleanly', () => {
    const { container, rerender } = render(
      <MarkdownAnswer content={'| 列一 | 列二 |\n| --- | --- |'} streaming />
    );
    expect(container.querySelector('table thead')).toBeInTheDocument();
    expect(container.querySelector('table tbody')).toBeNull();
    expect(container.querySelector('.stream-caret')).toBeInTheDocument();

    rerender(<MarkdownAnswer content="" streaming />);
    expect(container.querySelector('.stream-caret')).toBeInTheDocument();

    rerender(<MarkdownAnswer content="" streaming={false} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders clickable [N] citations across headings, prose, bold spans, lists, blockquotes, and tables while leaving unknown refs as plain text', () => {
    const markdown = [
      '## 章节总结 [1]',
      '',
      '正文中引用 **核心结论 [1]** 与补充证据 [2]，未知编号 [99] 不生成按钮。',
      '',
      '- 列表证据 [1]',
      '1. 有序列表证据 [2]',
      '',
      '> 引文内容 [1]',
      '',
      '| 项目 | 出处 |',
      '| --- | --- |',
      '| 校验词 | [2] |'
    ].join('\n');

    const onOpenCitation = vi.fn();
    render(
      <MarkdownAnswer content={markdown} citations={CITATIONS} onOpenCitation={onOpenCitation} />
    );

    const ref1Buttons = screen.getAllByRole('button', { name: '[1]' });
    const ref2Buttons = screen.getAllByRole('button', { name: '[2]' });
    expect(ref1Buttons).toHaveLength(4);
    expect(ref2Buttons).toHaveLength(3);
    expect(screen.queryByRole('button', { name: '[99]' })).not.toBeInTheDocument();
    expect(screen.getByText(/未知编号 \[99\] 不生成按钮/)).toBeInTheDocument();

    expect(ref1Buttons[0]).toHaveClass('answer-ref');
    expect(ref1Buttons[0]).toHaveAttribute('title', '跳转到 RAG 检索手册 page:3');

    fireEvent.click(ref1Buttons[1]);
    fireEvent.click(ref2Buttons[2]);
    expect(onOpenCitation).toHaveBeenNthCalledWith(1, CITATIONS[0]);
    expect(onOpenCitation).toHaveBeenNthCalledWith(2, CITATIONS[1]);
  });

  it('appends the streaming caret only while streaming and handles partial markdown gracefully', () => {
    const { container, rerender } = render(
      <MarkdownAnswer content="正在流式输出 **尚未闭合的加粗" streaming />
    );

    const caret = container.querySelector('.stream-caret');
    expect(caret).toBeInTheDocument();
    expect(caret).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('p').textContent).toBe('正在流式输出 **尚未闭合的加粗');

    rerender(<MarkdownAnswer content="正在流式输出 **已经闭合的加粗**" streaming={false} />);
    expect(container.querySelector('.stream-caret')).toBeNull();
    expect(container.querySelector('strong').textContent).toBe('已经闭合的加粗');
  });

  it('renders raw HTML and dangerous link schemes safely with zero XSS injection', () => {
    const payload = [
      '<script>window.__xss = true</script>',
      '<img src="x" onerror="window.__xss = true" />',
      '<svg onload="alert(1)"></svg>',
      '[点击触发](javascript:alert(1))',
      '[数据载荷](data:text/html,<script>alert(1)</script>)'
    ].join('\n');

    const { container } = render(<MarkdownAnswer content={payload} />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<script>window.__xss = true</script>');
    expect(container.textContent).toContain('<img src="x" onerror="window.__xss = true" />');
    expect(container.textContent).toContain('点击触发');
    expect(container.textContent).toContain('数据载荷');
  });
});
