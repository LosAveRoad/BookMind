import React, { useMemo } from 'react';

const MAX_BLOCK_DEPTH = 8;
const MAX_INLINE_DEPTH = 8;

const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const BACKTICK_FENCE_RE = /^ {0,3}(`{3,})([^`]*)$/;
const TILDE_FENCE_RE = /^ {0,3}(~{3,})(.*)$/;
const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/;
const UL_ITEM_RE = /^( *)[-*+][ \t]+(.*)$/;
const OL_ITEM_RE = /^( *)(\d+)\.[ \t]+(.*)$/;
const BLANK_RE = /^[ \t]*$/;

const ESCAPABLE_CHARS = new Set([
  '\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '~', '|', '>'
]);

function normalizeLines(content) {
  return String(content ?? '').replace(/\r\n?/g, '\n').split('\n');
}

function matchFenceOpen(line) {
  const backtick = BACKTICK_FENCE_RE.exec(line);
  if (backtick) {
    const info = backtick[2].trim();
    return {
      char: '`',
      length: backtick[1].length,
      language: info ? info.split(/\s+/)[0] : ''
    };
  }
  const tilde = TILDE_FENCE_RE.exec(line);
  if (tilde) {
    const info = tilde[2].trim();
    return {
      char: '~',
      length: tilde[1].length,
      language: info ? info.split(/\s+/)[0] : ''
    };
  }
  return null;
}

function isFenceClose(line, fence) {
  const trimmed = line.replace(/^ {0,3}/, '');
  if (!trimmed.startsWith(fence.char)) return false;
  let count = 0;
  while (count < trimmed.length && trimmed[count] === fence.char) {
    count += 1;
  }
  return count >= fence.length && BLANK_RE.test(trimmed.slice(count));
}

function matchListItem(line) {
  if (HR_RE.test(line)) return null;
  const ul = UL_ITEM_RE.exec(line);
  if (ul) {
    return { ordered: false, indent: ul[1].length, start: 1, text: ul[2] };
  }
  const ol = OL_ITEM_RE.exec(line);
  if (ol) {
    return { ordered: true, indent: ol[1].length, start: Number(ol[2]), text: ol[3] };
  }
  return null;
}

function splitTableRow(line) {
  let raw = line.trim();
  if (raw.startsWith('|')) raw = raw.slice(1);
  if (raw.endsWith('|') && !raw.endsWith('\\|')) raw = raw.slice(0, -1);

  const cells = [];
  let current = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length && raw[i + 1] === '|') {
      current += '|';
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickCount = 1;
      while (i + tickCount < raw.length && raw[i + tickCount] === '`') {
        tickCount += 1;
      }
      const close = findInlineCodeClose(raw, i + tickCount, tickCount);
      if (close) {
        current += raw.slice(i, close.nextIndex).replace(/\\\|/g, '|');
        i = close.nextIndex;
        continue;
      }
      current += raw.slice(i, i + tickCount);
      i += tickCount;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableDelimiter(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !/^[ \t|:-]+$/.test(trimmed)) return null;
  const cells = splitTableRow(trimmed);
  if (!cells.length) return null;
  if (cells.length === 1 && !(trimmed.startsWith('|') && trimmed.endsWith('|'))) return null;

  const alignments = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) alignments.push('center');
    else if (right) alignments.push('right');
    else if (left) alignments.push('left');
    else alignments.push(null);
  }
  return alignments;
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return null;
  const headerLine = lines[index];
  if (
    BLANK_RE.test(headerLine)
    || !headerLine.includes('|')
    || matchFenceOpen(headerLine)
    || HEADING_RE.test(headerLine)
    || HR_RE.test(headerLine)
    || BLOCKQUOTE_RE.test(headerLine)
  ) {
    return null;
  }
  const alignments = parseTableDelimiter(lines[index + 1]);
  if (!alignments) return null;
  const headers = splitTableRow(headerLine);
  if (!headers.length || headers.length !== alignments.length) return null;
  return { headers, alignments };
}

function isBlockBoundary(lines, index) {
  const line = lines[index];
  if (BLANK_RE.test(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (BLOCKQUOTE_RE.test(line)) return true;
  const listItem = matchListItem(line);
  if (listItem && listItem.indent <= 3) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function parseList(lines, startIndex, depth) {
  const first = matchListItem(lines[startIndex]);
  const ordered = first.ordered;
  const baseIndent = first.indent;
  const start = first.ordered ? first.start : 1;
  const items = [];
  let i = startIndex;

  while (i < lines.length) {
    const itemMatch = matchListItem(lines[i]);
    if (!itemMatch || itemMatch.ordered !== ordered || itemMatch.indent !== baseIndent) {
      break;
    }

    const itemLines = [itemMatch.text];
    const nestedLines = [];
    let nestedFence = null;
    i += 1;

    while (i < lines.length) {
      const line = lines[i];

      if (nestedFence) {
        nestedLines.push(line);
        if (isFenceClose(line.trimStart(), nestedFence)) {
          nestedFence = null;
        }
        i += 1;
        continue;
      }

      if (BLANK_RE.test(line)) {
        let nextIdx = i + 1;
        while (nextIdx < lines.length && BLANK_RE.test(lines[nextIdx])) {
          nextIdx += 1;
        }
        if (nextIdx >= lines.length) {
          i = nextIdx;
          break;
        }
        const nextLine = lines[nextIdx];
        const nextIndent = nextLine.match(/^ */)[0].length;
        const nextItem = matchListItem(nextLine);
        if (nextIndent > baseIndent) {
          nestedLines.push('');
          i = nextIdx;
          continue;
        }
        if (nextItem && nextItem.ordered === ordered && nextItem.indent === baseIndent) {
          i = nextIdx;
          break;
        }
        break;
      }

      const indent = line.match(/^ */)[0].length;
      if (indent <= baseIndent && HR_RE.test(line)) {
        break;
      }

      const subItem = matchListItem(line);
      if (subItem) {
        if (subItem.indent > baseIndent) {
          nestedLines.push(line);
          i += 1;
          continue;
        }
        break;
      }

      if (nestedLines.length > 0) {
        if (indent > baseIndent) {
          const maybeFence = matchFenceOpen(line.trimStart());
          if (maybeFence) nestedFence = maybeFence;
          nestedLines.push(line);
          i += 1;
          continue;
        }
        break;
      }

      if (indent > baseIndent) {
        const trimmedLine = line.trimStart();
        const maybeFence = matchFenceOpen(trimmedLine);
        if (maybeFence || BLOCKQUOTE_RE.test(trimmedLine) || HEADING_RE.test(trimmedLine)) {
          if (maybeFence) nestedFence = maybeFence;
          nestedLines.push(line);
          i += 1;
          continue;
        }
      }

      if (
        indent <= baseIndent
        && (
          HEADING_RE.test(line)
          || matchFenceOpen(line)
          || BLOCKQUOTE_RE.test(line)
          || isTableStart(lines, i)
        )
      ) {
        break;
      }

      itemLines.push(line.trim());
      i += 1;
    }

    let children = [];
    if (nestedLines.length > 0) {
      if (depth < MAX_BLOCK_DEPTH) {
        let minIndent = Infinity;
        for (const nl of nestedLines) {
          if (!BLANK_RE.test(nl)) {
            minIndent = Math.min(minIndent, nl.match(/^ */)[0].length);
          }
        }
        const stripIndent = Number.isFinite(minIndent) ? minIndent : 0;
        const dedented = nestedLines.map((nl) => (BLANK_RE.test(nl) ? '' : nl.slice(stripIndent)));
        children = parseBlocks(dedented, depth + 1);
      } else {
        for (const nl of nestedLines) {
          if (!BLANK_RE.test(nl)) itemLines.push(nl.trim());
        }
      }
    }

    items.push({ lines: itemLines, children });
  }

  return {
    block: { type: 'list', ordered, start, items },
    nextIndex: i
  };
}

function parseBlocks(lines, depth = 0) {
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (BLANK_RE.test(line)) {
      i += 1;
      continue;
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines = [];
      let unclosed = true;
      i += 1;
      while (i < lines.length) {
        if (isFenceClose(lines[i], fence)) {
          unclosed = false;
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        type: 'code',
        language: fence.language,
        content: codeLines.join('\n'),
        unclosed
      });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const text = (heading[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        text
      });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const tableStart = isTableStart(lines, i);
    if (tableStart) {
      const rows = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i];
        if (
          BLANK_RE.test(rowLine)
          || !rowLine.includes('|')
          || matchFenceOpen(rowLine)
          || HEADING_RE.test(rowLine)
          || HR_RE.test(rowLine)
          || BLOCKQUOTE_RE.test(rowLine)
        ) {
          break;
        }
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push({
        type: 'table',
        headers: tableStart.headers,
        alignments: tableStart.alignments,
        rows
      });
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const match = BLOCKQUOTE_RE.exec(lines[i]);
        if (!match) break;
        quoteLines.push(match[1]);
        i += 1;
      }
      const innerBlocks = depth < MAX_BLOCK_DEPTH
        ? parseBlocks(quoteLines, depth + 1)
        : [{ type: 'paragraph', lines: quoteLines.filter((ql) => !BLANK_RE.test(ql)) }];
      blocks.push({
        type: 'blockquote',
        blocks: innerBlocks
      });
      continue;
    }

    const listItem = matchListItem(line);
    if (listItem && listItem.indent <= 3) {
      const parsed = parseList(lines, i, depth);
      blocks.push(parsed.block);
      i = parsed.nextIndex;
      continue;
    }

    const paraLines = [line];
    i += 1;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({
      type: 'paragraph',
      lines: paraLines
    });
  }

  return blocks;
}

function isAsciiWordChar(ch) {
  return Boolean(ch) && /[A-Za-z0-9]/.test(ch);
}

function isWhitespace(ch) {
  return Boolean(ch) && /\s/.test(ch);
}

function findInlineCodeClose(text, startIdx, tickCount) {
  let pos = startIdx;
  while (pos < text.length) {
    if (text[pos] === '`') {
      let run = 1;
      while (pos + run < text.length && text[pos + run] === '`') {
        run += 1;
      }
      if (run === tickCount) {
        let content = text.slice(startIdx, pos);
        if (
          content.length >= 2
          && content.startsWith(' ')
          && content.endsWith(' ')
          && /[^ ]/.test(content)
        ) {
          content = content.slice(1, -1);
        }
        return { content, nextIndex: pos + run };
      }
      pos += run;
      continue;
    }
    pos += 1;
  }
  return null;
}

function findClosingDelimiter(text, startIdx, delimiter, options = {}) {
  const { checkWordBoundary = false } = options;
  const delimChar = delimiter[0];
  const delimLen = delimiter.length;
  let pos = startIdx;

  while (pos < text.length) {
    const ch = text[pos];
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (pos + ticks < text.length && text[pos + ticks] === '`') {
        ticks += 1;
      }
      const close = findInlineCodeClose(text, pos + ticks, ticks);
      if (close) {
        pos = close.nextIndex;
        continue;
      }
      pos += ticks;
      continue;
    }
    if (ch === delimChar) {
      let runLen = 1;
      while (pos + runLen < text.length && text[pos + runLen] === delimChar) {
        runLen += 1;
      }

      if (delimChar === '*' && delimLen === 1) {
        if ((runLen === 1 || runLen === 3) && pos > startIdx) {
          const closePos = pos + runLen - 1;
          if (!isWhitespace(text[closePos - 1])) {
            return closePos;
          }
        }
      } else if (delimChar === '*' && delimLen === 2) {
        if (runLen >= 2 && pos > startIdx) {
          const closePos = runLen === 3 ? pos + 1 : pos;
          if (closePos > startIdx && !isWhitespace(text[closePos - 1])) {
            return closePos;
          }
        }
      } else if (runLen >= delimLen && pos > startIdx) {
        const closePos = pos;
        const afterChar = text[closePos + delimLen];
        const boundaryOk = !checkWordBoundary || !isAsciiWordChar(afterChar);
        if (boundaryOk && !isWhitespace(text[closePos - 1])) {
          return closePos;
        }
      }

      pos += runLen;
      continue;
    }
    pos += 1;
  }
  return -1;
}

function hasUriScheme(url) {
  return /^[a-z][a-z0-9+.-]*:/i.test(url.trim());
}

function isSafeUrl(url) {
  if (!url) return false;
  const trimmed = url.trim();
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return /^(?:https?:\/\/|mailto:)/i.test(trimmed);
}

function parseMarkdownLink(text, startIdx) {
  if (text[startIdx] !== '[') return null;
  let pos = startIdx + 1;
  let bracketDepth = 1;

  while (pos < text.length && bracketDepth > 0) {
    const ch = text[pos];
    if (ch === '\\' && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (ch === '`') {
      let ticks = 1;
      while (pos + ticks < text.length && text[pos + ticks] === '`') ticks += 1;
      const close = findInlineCodeClose(text, pos + ticks, ticks);
      if (close) {
        pos = close.nextIndex;
        continue;
      }
      pos += ticks;
      continue;
    }
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth -= 1;
    pos += 1;
  }

  if (bracketDepth !== 0 || text[pos] !== '(') return null;
  const label = text.slice(startIdx + 1, pos - 1);
  let urlPos = pos + 1;
  let parenDepth = 1;

  while (urlPos < text.length && parenDepth > 0) {
    const ch = text[urlPos];
    if (ch === '\\' && urlPos + 1 < text.length) {
      urlPos += 2;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    urlPos += 1;
  }

  if (parenDepth !== 0) return null;
  const rawDest = text.slice(pos + 1, urlPos - 1).trim();
  if (!rawDest) return null;

  let url = rawDest;
  if (url.startsWith('<') && url.includes('>')) {
    url = url.slice(1, url.indexOf('>')).trim();
  } else {
    url = url.split(/\s+/)[0];
  }

  if (!hasUriScheme(url)) return null;

  return {
    label,
    url,
    safe: isSafeUrl(url),
    nextIndex: urlPos
  };
}

function citationTitle(citation) {
  const details = [citation.bookTitle, citation.locator].filter(Boolean).join(' ');
  return details ? `跳转到 ${details}` : `跳转到引用 [${citation.refNumber}]`;
}

function parseInline(text, ctx, keyPrefix, depth = 0) {
  const nodes = [];
  let buffer = '';
  let tokenIndex = 0;
  let i = 0;

  const flush = () => {
    if (buffer) {
      nodes.push(buffer);
      buffer = '';
    }
  };

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < text.length && ESCAPABLE_CHARS.has(text[i + 1])) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === '`') {
      let tickCount = 1;
      while (i + tickCount < text.length && text[i + tickCount] === '`') {
        tickCount += 1;
      }
      const close = findInlineCodeClose(text, i + tickCount, tickCount);
      if (close) {
        flush();
        nodes.push(<code key={`${keyPrefix}-c-${tokenIndex++}`}>{close.content}</code>);
        i = close.nextIndex;
        continue;
      }
      buffer += text.slice(i, i + tickCount);
      i += tickCount;
      continue;
    }

    if (ch === '[') {
      const refMatch = /^\[(\d+)\]/.exec(text.slice(i));
      if (refMatch) {
        const refNumber = Number(refMatch[1]);
        const citation = ctx.citationMap.get(refNumber);
        const maybeLink = text[i + refMatch[0].length] === '(' ? parseMarkdownLink(text, i) : null;
        if (citation && !(maybeLink && maybeLink.safe)) {
          flush();
          nodes.push(
            <button
              key={`${keyPrefix}-ref-${tokenIndex++}`}
              type="button"
              className="answer-ref"
              title={citationTitle(citation)}
              onClick={() => ctx.onOpenCitation(citation)}
            >
              {refMatch[0]}
            </button>
          );
          i += refMatch[0].length;
          continue;
        }
      }

      if (depth < MAX_INLINE_DEPTH) {
        const link = parseMarkdownLink(text, i);
        if (link) {
          flush();
          const linkKey = `${keyPrefix}-a-${tokenIndex++}`;
          const labelNodes = parseInline(link.label, ctx, `${linkKey}-lbl`, depth + 1);
          if (link.safe) {
            nodes.push(
              <a key={linkKey} href={link.url} target="_blank" rel="noopener noreferrer">
                {labelNodes}
              </a>
            );
          } else {
            nodes.push(<React.Fragment key={linkKey}>{labelNodes}</React.Fragment>);
          }
          i = link.nextIndex;
          continue;
        }
      }

      buffer += ch;
      i += 1;
      continue;
    }

    if (depth < MAX_INLINE_DEPTH) {
      if (text.startsWith('***', i) && !isWhitespace(text[i + 3])) {
        const closePos = findClosingDelimiter(text, i + 3, '***');
        if (closePos !== -1) {
          flush();
          const elKey = `${keyPrefix}-bi-${tokenIndex++}`;
          const inner = text.slice(i + 3, closePos);
          nodes.push(
            <strong key={elKey}>
              <em>{parseInline(inner, ctx, elKey, depth + 1)}</em>
            </strong>
          );
          i = closePos + 3;
          continue;
        }
      }

      if (text.startsWith('**', i) && !isWhitespace(text[i + 2])) {
        const closePos = findClosingDelimiter(text, i + 2, '**');
        if (closePos !== -1) {
          flush();
          const elKey = `${keyPrefix}-b-${tokenIndex++}`;
          const inner = text.slice(i + 2, closePos);
          nodes.push(
            <strong key={elKey}>{parseInline(inner, ctx, elKey, depth + 1)}</strong>
          );
          i = closePos + 2;
          continue;
        }
      }

      if (
        text.startsWith('__', i)
        && !isAsciiWordChar(text[i - 1])
        && !isWhitespace(text[i + 2])
      ) {
        const closePos = findClosingDelimiter(text, i + 2, '__', { checkWordBoundary: true });
        if (closePos !== -1) {
          flush();
          const elKey = `${keyPrefix}-ub-${tokenIndex++}`;
          const inner = text.slice(i + 2, closePos);
          nodes.push(
            <strong key={elKey}>{parseInline(inner, ctx, elKey, depth + 1)}</strong>
          );
          i = closePos + 2;
          continue;
        }
      }

      if (text.startsWith('~~', i) && !isWhitespace(text[i + 2])) {
        const closePos = findClosingDelimiter(text, i + 2, '~~');
        if (closePos !== -1) {
          flush();
          const elKey = `${keyPrefix}-del-${tokenIndex++}`;
          const inner = text.slice(i + 2, closePos);
          nodes.push(
            <del key={elKey}>{parseInline(inner, ctx, elKey, depth + 1)}</del>
          );
          i = closePos + 2;
          continue;
        }
      }

      if (ch === '*' && text[i + 1] !== '*' && !isWhitespace(text[i + 1])) {
        const closePos = findClosingDelimiter(text, i + 1, '*');
        if (closePos !== -1) {
          flush();
          const elKey = `${keyPrefix}-em-${tokenIndex++}`;
          const inner = text.slice(i + 1, closePos);
          nodes.push(
            <em key={elKey}>{parseInline(inner, ctx, elKey, depth + 1)}</em>
          );
          i = closePos + 1;
          continue;
        }
      }

      if (
        ch === '_'
        && text[i + 1] !== '_'
        && !isAsciiWordChar(text[i - 1])
        && !isWhitespace(text[i + 1])
      ) {
        const closePos = findClosingDelimiter(text, i + 1, '_', { checkWordBoundary: true });
        if (closePos !== -1) {
          flush();
          const elKey = `${keyPrefix}-uem-${tokenIndex++}`;
          const inner = text.slice(i + 1, closePos);
          nodes.push(
            <em key={elKey}>{parseInline(inner, ctx, elKey, depth + 1)}</em>
          );
          i = closePos + 1;
          continue;
        }
      }
    }

    buffer += ch;
    i += 1;
  }

  flush();
  return nodes;
}

function renderLinesWithBreaks(lines, ctx, keyPrefix, trailingCaret = false) {
  const nodes = [];
  lines.forEach((line, index) => {
    if (index > 0) {
      nodes.push(<br key={`${keyPrefix}-br-${index}`} />);
    }
    const cleaned = index < lines.length - 1 ? line.replace(/(?:[ \t]{2,}|\\)$/, '') : line;
    nodes.push(...parseInline(cleaned, ctx, `${keyPrefix}-l${index}`));
  });
  if (trailingCaret) {
    nodes.push(<span key={`${keyPrefix}-caret`} className="stream-caret" aria-hidden="true" />);
  }
  return nodes;
}

function renderBlocks(blocks, ctx, keyPrefix, streaming = false) {
  return blocks.map((block, index) => {
    const isLast = streaming && index === blocks.length - 1;
    const key = `${keyPrefix}-b-${index}`;

    switch (block.type) {
      case 'heading': {
        const Tag = `h${Math.min(6, Math.max(1, block.level))}`;
        return (
          <Tag key={key}>
            {parseInline(block.text, ctx, `${key}-h`)}
            {isLast && <span className="stream-caret" aria-hidden="true" />}
          </Tag>
        );
      }

      case 'hr':
        return (
          <React.Fragment key={key}>
            <hr />
            {isLast && <span className="stream-caret" aria-hidden="true" />}
          </React.Fragment>
        );

      case 'code':
        return (
          <div key={key} className="md-code-block">
            <div className="md-code-header">
              <span className="md-code-lang">{block.language || 'code'}</span>
            </div>
            <pre>
              <code>
                {block.content}
                {isLast && <span className="stream-caret" aria-hidden="true" />}
              </code>
            </pre>
          </div>
        );

      case 'blockquote':
        return (
          <blockquote key={key}>
            {block.blocks.length > 0
              ? renderBlocks(block.blocks, ctx, `${key}-q`, isLast)
              : (isLast ? <span className="stream-caret" aria-hidden="true" /> : null)}
          </blockquote>
        );

      case 'table':
        return (
          <React.Fragment key={key}>
            <div className="md-table-wrap">
              <table>
                <thead>
                  <tr>
                    {block.headers.map((cell, cellIdx) => (
                      <th
                        key={`${key}-th-${cellIdx}`}
                        style={block.alignments[cellIdx] ? { textAlign: block.alignments[cellIdx] } : undefined}
                      >
                        {parseInline(cell, ctx, `${key}-th-${cellIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                {block.rows.length > 0 && (
                  <tbody>
                    {block.rows.map((row, rowIdx) => (
                      <tr key={`${key}-tr-${rowIdx}`}>
                        {block.headers.map((_, cellIdx) => (
                          <td
                            key={`${key}-td-${rowIdx}-${cellIdx}`}
                            style={block.alignments[cellIdx] ? { textAlign: block.alignments[cellIdx] } : undefined}
                          >
                            {parseInline(row[cellIdx] ?? '', ctx, `${key}-td-${rowIdx}-${cellIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                )}
              </table>
            </div>
            {isLast && <span className="stream-caret" aria-hidden="true" />}
          </React.Fragment>
        );

      case 'list': {
        const ListTag = block.ordered ? 'ol' : 'ul';
        const listProps = block.ordered && block.start !== 1 ? { start: block.start } : {};
        return (
          <ListTag key={key} {...listProps}>
            {block.items.map((item, itemIdx) => {
              const isLastItem = isLast && itemIdx === block.items.length - 1;
              const hasChildren = item.children && item.children.length > 0;
              return (
                <li key={`${key}-li-${itemIdx}`}>
                  {renderLinesWithBreaks(item.lines, ctx, `${key}-li-${itemIdx}`, isLastItem && !hasChildren)}
                  {hasChildren && renderBlocks(item.children, ctx, `${key}-li-${itemIdx}-sub`, isLastItem)}
                </li>
              );
            })}
          </ListTag>
        );
      }

      case 'paragraph':
      default:
        return (
          <p key={key}>
            {renderLinesWithBreaks(block.lines, ctx, `${key}-p`, isLast)}
          </p>
        );
    }
  });
}

export default function MarkdownAnswer({
  content = '',
  citations = [],
  streaming = false,
  onOpenCitation = () => {}
}) {
  const citationMap = useMemo(() => {
    const map = new Map();
    if (Array.isArray(citations)) {
      for (const item of citations) {
        if (!item) continue;
        const ref = Number(item.refNumber);
        if (Number.isFinite(ref) && !map.has(ref)) {
          map.set(ref, item);
        }
      }
    }
    return map;
  }, [citations]);

  const blocks = useMemo(() => {
    const raw = String(content ?? '');
    if (!raw) return [];
    return parseBlocks(normalizeLines(raw), 0);
  }, [content]);

  if (!blocks.length) {
    return streaming ? <span className="stream-caret" aria-hidden="true" /> : null;
  }

  return <>{renderBlocks(blocks, { citationMap, onOpenCitation }, 'md', Boolean(streaming))}</>;
}
