import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askRagStream,
  createWorkspace,
  deleteBook,
  deleteWorkspace,
  getBook,
  getChapter,
  getChapters,
  getHealth,
  getLibraryStatus,
  getLlmSettings,
  listBooks,
  listPlugins,
  listWorkspaces,
  resetLlmSettings,
  scanLibrary,
  scanWorkspace,
  searchRag,
  updateLlmSettings,
  uploadBook
} from './api.js';

function streamingResponse(chunks) {
  let index = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () => (index < chunks.length
          ? { value: new TextEncoder().encode(chunks[index++]), done: false }
          : { value: undefined, done: true }),
        cancel: async () => {},
        releaseLock: () => {}
      })
    }
  };
}

describe('library API client', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('encodes workspace, format and keyword filters and returns book summaries', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });
    await listBooks({ workspace: 'ws-1', format: 'txt', query: '分布式 系统' });
    expect(fetch).toHaveBeenCalledWith(
      '/api/books?workspace=ws-1&format=txt&q=%E5%88%86%E5%B8%83%E5%BC%8F+%E7%B3%BB%E7%BB%9F',
      undefined
    );
  });

  it('calls workspace list, create, scan and delete endpoints', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ workspace: { id: 'ws-1' } }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ scannedCount: 2 }) })
      .mockResolvedValueOnce({ ok: true, status: 204 });

    await listWorkspaces();
    await createWorkspace({ name: '课程', path: '/tmp/books' });
    await scanWorkspace('ws / 1');
    await expect(deleteWorkspace('ws / 1')).resolves.toBeNull();

    expect(fetch.mock.calls.map(([url, options]) => [url, options?.method || 'GET'])).toEqual([
      ['/api/workspaces', 'GET'],
      ['/api/workspaces', 'POST'],
      ['/api/workspaces/ws%20%2F%201/scan', 'POST'],
      ['/api/workspaces/ws%20%2F%201', 'DELETE']
    ]);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ name: '课程', path: '/tmp/books' });
  });

  it('preserves structured backend error codes', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ code: 'UNSUPPORTED_FORMAT', message: 'PDF plugin unavailable' })
    });
    await expect(listBooks()).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT', status: 422, message: 'PDF plugin unavailable' });
  });

  it('uses multipart upload without manually setting Content-Type and supports workspace param', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: 'b1' }) });
    const file = new File(['content'], 'demo.txt', { type: 'text/plain' });
    await uploadBook(file, { workspace: 'ws-2' });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('/api/books/upload');
    expect(options.method).toBe('POST');
    expect(options.body).toBeInstanceOf(FormData);
    expect(options.body.get('file')).toBe(file);
    expect(options.body.get('workspace')).toBe('ws-2');
    expect(options.headers).toBeUndefined();
  });

  it('loads book details, chapter summaries and encoded chapter content', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });

    await getBook('book / 1');
    await getChapters('book / 1');
    await getChapter('book / 1', 2);

    expect(fetch.mock.calls.map(([url, options]) => [url, options?.method || 'GET'])).toEqual([
      ['/api/books/book%20%2F%201', 'GET'],
      ['/api/books/book%20%2F%201/chapters', 'GET'],
      ['/api/books/book%20%2F%201/chapters/2', 'GET']
    ]);
  });

  it('calls scan, status and encoded delete endpoints', async () => {
    global.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ scannedCount: 0 }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ failures: [] }) })
      .mockResolvedValueOnce({ ok: true, status: 204 });
    await scanLibrary();
    await getLibraryStatus();
    await expect(deleteBook('book / 1')).resolves.toBeNull();
    expect(fetch.mock.calls.map(([url, options]) => [url, options?.method || 'GET'])).toEqual([
      ['/api/library/scan', 'POST'],
      ['/api/library/status', 'GET'],
      ['/api/books/book%20%2F%201', 'DELETE']
    ]);
  });

  it('loads the health probe, LLM settings and plugin registry', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });

    await getHealth();
    await listPlugins();
    await getLlmSettings();
    await updateLlmSettings({ baseUrl: 'https://api.deepseek.com/v1', apiKey: 'demo', model: 'deepseek-chat' });
    await resetLlmSettings();

    expect(fetch.mock.calls.map(([url, options]) => [url, options?.method || 'GET'])).toEqual([
      ['/api/health', 'GET'],
      ['/api/plugins', 'GET'],
      ['/api/settings/llm', 'GET'],
      ['/api/settings/llm', 'PUT'],
      ['/api/settings/llm', 'DELETE']
    ]);
  });

  it('encodes local RAG search filters', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });

    await searchRag({ query: '蓝鹭 校验', bookId: 'book 1', topK: 5 });

    expect(fetch).toHaveBeenCalledWith('/api/rag/search?q=%E8%93%9D%E9%B9%AD+%E6%A0%A1%E9%AA%8C&bookId=book+1&topK=5', undefined);
  });

  it('posts the question and dispatches SSE events in order', async () => {
    global.fetch = vi.fn().mockResolvedValue(streamingResponse([
      'event: citations\ndata: [{"refNumber":1,"bookId":"b1","locator":"page:3"}]\n\n',
      'event: delta\ndata: {"content":"根据书中第 3 页 [1]，"}\n\nevent: delta\nda',
      'ta: {"content":"先召回原文。"}\n\nevent: done\ndata: {"model":"gpt-4o-mini"}\n\n'
    ]));
    const handlers = { onCitations: vi.fn(), onDelta: vi.fn(), onDone: vi.fn() };

    await expect(askRagStream({ question: '什么是 RAG？', topK: 5, history: [] }, handlers)).resolves.toEqual({ model: 'gpt-4o-mini' });

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe('/api/rag/ask/stream');
    expect(options.method).toBe('POST');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(options.body)).toEqual({ question: '什么是 RAG？', topK: 5, history: [] });
    expect(handlers.onCitations).toHaveBeenCalledWith([{ refNumber: 1, bookId: 'b1', locator: 'page:3' }]);
    expect(handlers.onDelta.mock.calls.map(([delta]) => delta)).toEqual(['根据书中第 3 页 [1]，', '先召回原文。']);
    expect(handlers.onDone).toHaveBeenCalledWith('gpt-4o-mini');
  });

  it('surfaces pre-stream HTTP errors and in-stream error events', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ code: 'LLM_NOT_CONFIGURED', message: 'LLM key missing' })
    });
    await expect(askRagStream({ question: 'q' }, {})).rejects.toMatchObject({ code: 'LLM_NOT_CONFIGURED', status: 503 });

    global.fetch = vi.fn().mockResolvedValue(streamingResponse([
      'event: citations\ndata: []\n\nevent: error\ndata: {"code":"LLM_TIMEOUT","message":"upstream timeout"}\n\n'
    ]));
    await expect(askRagStream({ question: 'q' }, {})).rejects.toMatchObject({ code: 'LLM_TIMEOUT', message: 'upstream timeout' });
  });
});
