import { createSseParser } from './ragStream.js';

export class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

async function readApiError(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Non-JSON error responses still surface a useful HTTP error.
  }
  return new ApiError(
    payload?.message || `请求失败（HTTP ${response.status}）`,
    payload?.code || 'HTTP_ERROR',
    response.status
  );
}

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw await readApiError(response);
  return response.status === 204 ? null : response.json();
}

export function listWorkspaces() {
  return request('/api/workspaces');
}

export function createWorkspace({ name = '', path = '' } = {}) {
  return request('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, path })
  });
}

export function scanWorkspace(id) {
  return request(`/api/workspaces/${encodeURIComponent(id)}/scan`, { method: 'POST' });
}

export function deleteWorkspace(id) {
  return request(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function listBooks({ workspace = '', format = '', query = '' } = {}) {
  const params = new URLSearchParams();
  if (workspace) params.set('workspace', workspace);
  if (format) params.set('format', format);
  if (query) params.set('q', query);
  const suffix = params.size ? `?${params.toString()}` : '';
  return request(`/api/books${suffix}`);
}

export function uploadBook(file, { workspace = '', fileName = '' } = {}) {
  const body = new FormData();
  if (fileName) body.append('file', file, fileName);
  else body.append('file', file);
  if (workspace) body.append('workspace', workspace);
  return request('/api/books/upload', { method: 'POST', body });
}

export function deleteBook(id) {
  return request(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function scanLibrary() {
  return request('/api/library/scan', { method: 'POST' });
}

export function getLibraryStatus() {
  return request('/api/library/status');
}

export function getHealth() {
  return request('/api/health');
}

export function getLlmSettings() {
  return request('/api/settings/llm');
}

export function updateLlmSettings(payload) {
  return request('/api/settings/llm', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

export function resetLlmSettings() {
  return request('/api/settings/llm', { method: 'DELETE' });
}

export function listPlugins() {
  return request('/api/plugins');
}

export function getBook(id) {
  return request(`/api/books/${encodeURIComponent(id)}`);
}

export function getChapters(id) {
  return request(`/api/books/${encodeURIComponent(id)}/chapters`);
}

export function getChapter(id, index) {
  return request(`/api/books/${encodeURIComponent(id)}/chapters/${index}`);
}

export function searchRag({ query, bookId = '', topK } = {}) {
  const params = new URLSearchParams();
  params.set('q', query);
  if (bookId) params.set('bookId', bookId);
  if (topK) params.set('topK', String(topK));
  return request(`/api/rag/search?${params.toString()}`);
}

/**
 * Consumes POST /api/rag/ask/stream (SSE over chunked HTTP/1.1) and dispatches
 * `citations` / `delta` / `error` / `done` events to the provided handlers.
 */
export async function askRagStream(payload, handlers = {}) {
  const response = await fetch('/api/rag/ask/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(payload),
    signal: handlers.signal
  });
  if (!response.ok) throw await readApiError(response);
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new ApiError('当前浏览器不支持流式响应', 'STREAM_UNSUPPORTED', response.status);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let model = '';
  let completed = false;
  const parser = createSseParser(({ event, data }) => {
    let parsed = null;
    if (data) {
      try {
        parsed = JSON.parse(data);
      } catch {
        throw new ApiError('流式响应格式异常', 'STREAM_MALFORMED', response.status);
      }
    }
    if (event === 'citations') handlers.onCitations?.(Array.isArray(parsed) ? parsed : []);
    else if (event === 'delta') handlers.onDelta?.(parsed?.content || '');
    else if (event === 'done') {
      model = parsed?.model || '';
      completed = true;
      handlers.onDone?.(model);
    } else if (event === 'error') {
      throw new ApiError(parsed?.message || '流式回答中断', parsed?.code || 'LLM_UPSTREAM_ERROR', response.status);
    }
  });

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } finally {
    if (!completed) reader.cancel?.().catch?.(() => {});
    reader.releaseLock?.();
  }

  return { model };
}
