import { describe, expect, it } from 'vitest';
import { createScopedReadRetryClaim, scopedReadState } from './scoped-read-resource';
import { readProjectFilePreview } from '../../services/project-file-content';
import { useLayoutStore } from '../../stores/layoutStore';

describe('scoped read identity', () => {
  const a = { owner: { projectId: 'a', path: 'README.md' }, attempt: null };
  const reopened = { ...a, owner: { ...a.owner } };
  const b = { ...a, owner: { projectId: 'b', path: 'README.md' } };
  const retry = { ...a, attempt: { owner: a.owner } };
  it('distinguishes idle, loading, failure, true empty and confirmed content', () => {
    expect(scopedReadState(null, null)).toEqual({ phase: 'idle' });
    expect(scopedReadState(a, null)).toEqual({ phase: 'loading' });
    expect(scopedReadState(a, { ticket: a, phase: 'error', message: '503' })).toEqual({ phase: 'error', message: '503' });
    expect(scopedReadState(a, { ticket: a, phase: 'ready', value: '' })).toEqual({ phase: 'ready', value: '' });
    expect(scopedReadState(a, { ticket: a, phase: 'ready', value: 'actual content' })).toEqual({ phase: 'ready', value: 'actual content' });
  });
  it.each([reopened, b, retry])('retires prior content and errors for a different opening or attempt', next => {
    expect(scopedReadState(next, { ticket: a, phase: 'ready', value: 'stale' })).toEqual({ phase: 'loading' });
    expect(scopedReadState(next, { ticket: a, phase: 'error', message: 'stale' })).toEqual({ phase: 'loading' });
    expect(scopedReadState(null, { ticket: a, phase: 'ready', value: 'stale' })).toEqual({ phase: 'idle' });
  });
  it('claims only one retry synchronously from each current failed ticket', () => {
    const claim = createScopedReadRetryClaim<object>();
    expect(claim(a, a, 'loading')).toBe(false);
    expect(claim(a, b, 'error')).toBe(false);
    expect(claim(a, a, 'ready')).toBe(false);
    expect(claim(a, a, 'error')).toBe(true);
    expect(claim(a, a, 'error')).toBe(false);
    expect(claim(retry, retry, 'error')).toBe(true);
    expect(claim(retry, retry, 'error')).toBe(false);
    expect(claim(a, null, 'error')).toBe(false);
    expect(claim(b, b, 'error')).toBe(true);
  });
  it('each file-preview setter call owns a unique opening, including reused objects and inline empty', () => {
    const prior = useLayoutStore.getState().filePreview;
    try {
      const selection = { projectId: 'a', path: 'README.md', content: '' };
      useLayoutStore.getState().setFilePreview(selection);
      const first = useLayoutStore.getState().filePreview;
      useLayoutStore.getState().setFilePreview(null);
      expect(useLayoutStore.getState().filePreview).toBeNull();
      useLayoutStore.getState().setFilePreview(selection);
      expect(useLayoutStore.getState().filePreview).toEqual(selection);
      expect(useLayoutStore.getState().filePreview).not.toBe(first);
      expect(useLayoutStore.getState().filePreview).not.toBe(selection);
    } finally { useLayoutStore.setState({ filePreview: prior }); }
  });
});

describe('file content receipt', () => {
  it('accepts the exact path with nonempty or confirmed empty contents', () => {
    expect(readProjectFilePreview({ path: 'README.md', content: '' }, 'README.md')).toEqual({content: '', truncated: false});
    expect(readProjectFilePreview({ path: 'sub/#资料.md', content: '  \n' }, 'sub/#资料.md')).toEqual({content: '  \n', truncated: false});
  });
  it('preserves the receipt’s completion flag independently of content length', () => {
    for (const truncated of [true, false]) {
      expect(readProjectFilePreview({path: 'example.txt', content: 'a', truncated}, 'example.txt'))
        .toEqual({content: 'a', truncated});
    }
  });
  it.each([null, {}, { path: 'README.md' }, { path: 'README.md', content: null },
    { path: 'README.md', content: '', truncated: 'false' }, { path: 'README.md', content: 0 }, { path: 'another.md', content: 'old' }])
  ('refuses malformed or mismatched receipts without fabricating an empty file', response => {
    expect(() => readProjectFilePreview(response, 'README.md')).toThrow();
  });
});
