import { describe, expect, it } from 'vitest';
import { ToolNodeSnapshotSchema, type ToolNodeConfig } from '@orkeva/shared';
import {
  httpResponseResult, httpResponseMetaText, httpResponseStateText, httpResultHasRecord, httpTerminalReceipt,
  httpReceiptOwner, ownsHttpReceipt,
} from './http-response-state';

const snapshot = (value: unknown) => ToolNodeSnapshotSchema.parse(value);
const config = (url: string, method: ToolNodeConfig['method'] = 'GET'): ToolNodeConfig => ({
  toolKind: 'http_client', url, method, headers: { A: 'synthetic', B: 'fixture' }, body: '',
});
const success = (httpStatus: number, responsePreview: string, updatedAt = 1) =>
  snapshot({ status: 'ok', httpStatus, latencyMs: 3, responsePreview, responseHeaders: {}, updatedAt });

describe('HTTP response presentation', () => {
  it.each([200, 204, 205, 206])('identifies only explicit successful empty response bodies (%i)', status => {
    const result = httpResponseResult(success(status, ''));
    expect(result).toEqual({ kind: 'empty', httpStatus: status, latencyMs: 3 });
    expect(httpResultHasRecord(result)).toBe(true);
    expect(httpResponseStateText(result, false)).toBe('Response received (no response body).');
    expect(httpResponseStateText(result, true)).toBe('已收到响应（无响应正文）。');
    expect(httpResponseMetaText(result)).toBe(`HTTP ${status} · 3ms`);
  });
  it('does not infer empty body from method/status/whitespace', () => {
    expect(httpResponseResult(snapshot({ status: 'ok', httpStatus: 204, latencyMs: 3 })).kind).toBe('unconfirmed');
    expect(httpResponseResult(snapshot({ status: 'ok', responsePreview: '' })).kind).toBe('unconfirmed');
    expect(httpResponseResult(success(200, ' \n\t'))).toMatchObject({ kind: 'body', body: ' \n\t' });
    expect(httpResponseResult(success(200, '{"synthetic":true}'))).toMatchObject({ kind: 'body', body: '{"synthetic":true}' });
    expect(httpResponseResult(success(200, '0'))).toMatchObject({ kind: 'body', body: '0' });
  });
  it('distinguishes unsent, in-progress and incomplete historical data', () => {
    expect(httpResponseResult(undefined)).toEqual({ kind: 'idle' });
    expect(httpResponseResult(snapshot({ status: 'idle' }))).toEqual({ kind: 'idle' });
    expect(httpResponseResult(snapshot({ status: 'running', responsePreview: 'previous', httpStatus: 200 }))).toEqual({ kind: 'running' });
    expect(httpResponseResult(snapshot({ status: 'idle', responsePreview: '' })).kind).toBe('unconfirmed');
    expect(httpResponseResult(snapshot({ status: 'ok', responsePreview: 'old preview' })))
      .toMatchObject({ kind: 'unconfirmed', preview: 'old preview' });
    expect(httpResponseResult(success(500, 'unconfirmed'))).toMatchObject({ kind: 'unconfirmed' });
    expect(httpResponseMetaText(httpResponseResult(snapshot({ status: 'ok', httpStatus: 200, responsePreview: '' })))).toBe('HTTP 200');
  });
  it('never displays a failed upstream or historical raw error/body as a successful response', () => {
    const error = httpResponseResult(snapshot({ status: 'error', httpStatus: 503, latencyMs: 5,
      error: 'synthetic-private-path-token', responsePreview: 'synthetic-private-error-body' }));
    expect(error).toEqual({ kind: 'failed', httpStatus: 503, latencyMs: 5, detail: undefined });
    expect(httpResponseStateText(error, false)).toBe('Request failed.');
    expect(httpResponseResult(snapshot({ status: 'error', error: 'Network fetch failed (ECONNREFUSED)' })))
      .toMatchObject({ kind: 'failed', detail: 'Network fetch failed (ECONNREFUSED)' });
    expect(httpResponseResult(snapshot({ status: 'error', error: 'Missing URL' })))
      .toMatchObject({ kind: 'failed', detail: 'Missing URL' });
  });
});

describe('same-opening HTTP receipt reconciliation', () => {
  const prior = success(204, '');
  const a = config('http://127.0.0.1:1/a', 'HEAD'), b = config('http://127.0.0.1:1/b');
  const owner = httpReceiptOwner({ toolConfig: a, toolSnapshot: prior }, b);
  it('accepts real explicit terminal snapshots without inventing a confirmation from missing fields', () => {
    expect(httpTerminalReceipt({ status: 'ok', httpStatus: 204, responsePreview: '' })).toMatchObject({ responsePreview: '' });
    expect(httpResponseResult(httpTerminalReceipt({ status: 'ok', httpStatus: 204 })).kind).toBe('unconfirmed');
    expect(httpTerminalReceipt({ responsePreview: '' })).toBeUndefined();
    expect(httpTerminalReceipt({ status: 'running' })).toBeUndefined();
    expect(httpTerminalReceipt({ status: 'ok', responsePreview: 17 })).toBeUndefined();
    expect(httpTerminalReceipt(null)).toBeUndefined();
    expect(httpTerminalReceipt({ status: 'error', error: 'Network fetch failed' })?.status).toBe('error');
  });
  it('allows prior or exact submitted configuration with the identical prior snapshot, including a cloned WS/PATCH echo', () => {
    expect(ownsHttpReceipt({ toolConfig: a, toolSnapshot: prior }, owner)).toBe(true);
    expect(ownsHttpReceipt({ toolConfig: { ...b, headers: { B: 'fixture', A: 'synthetic' } }, toolSnapshot: structuredClone(prior) }, owner)).toBe(true);
  });
  it('rejects a newer result even in the same millisecond, a changed request, or another tool kind', () => {
    expect(ownsHttpReceipt({ toolConfig: b, toolSnapshot: success(200, 'new', 1) }, owner)).toBe(false);
    expect(ownsHttpReceipt({ toolConfig: b, toolSnapshot: success(204, '', 2) }, owner)).toBe(false);
    expect(ownsHttpReceipt({ toolConfig: config('http://127.0.0.1:1/c'), toolSnapshot: prior }, owner)).toBe(false);
    expect(ownsHttpReceipt({ toolConfig: { toolKind: 'terminal' }, toolSnapshot: prior }, owner)).toBe(false);
    expect(ownsHttpReceipt({ toolConfig: { ...b, headers: { A: 'different' } }, toolSnapshot: prior }, owner)).toBe(false);
  });
});
