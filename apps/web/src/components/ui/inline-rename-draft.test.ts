import { describe, expect, it, vi } from 'vitest';
import { createInlineRenameDraft } from './inline-rename-draft';
import type { AcknowledgedFieldDraft } from './acknowledged-field-draft';

describe('inline rename acknowledgements', () => {
  it('keeps raw text through a rejection, blur does not retry, explicit retry does', async () => {
    const save = vi.fn().mockRejectedValueOnce(Error('503')).mockResolvedValueOnce(true);
    const onDraft = vi.fn();
    const control = createInlineRenameDraft(() => 'Original', save, onDraft);
    control.change(' new name ');
    await control.commit('explicit');
    expect(onDraft).toHaveBeenLastCalledWith({ phase: 'failed', text: ' new name ' });
    await control.commit('blur');
    expect(save).toHaveBeenCalledTimes(1);
    await control.commit('explicit');
    expect(save.mock.calls).toEqual([[' new name '], [' new name ']]);
    expect(onDraft).toHaveBeenLastCalledWith(null);
  });
  it('does not mutate later editing, even if an older receipt succeeds', async () => {
    let release!: (ok: boolean) => void;
    const save = vi.fn().mockImplementation(() => new Promise<boolean>(done => { release = done; }));
    let draft: AcknowledgedFieldDraft | null = null;
    const control = createInlineRenameDraft(() => 'Original', save, next => { draft = next; });
    control.change('first');
    const commit = control.commit('explicit');
    control.change('second');
    release(true); await commit;
    expect(draft).toEqual({ phase: 'editing', text: 'second' });
    control.cancel(); expect(draft).toBeNull();
  });
  it('unchanged text closes without network mutation', async () => {
    const save = vi.fn(); const onDraft = vi.fn();
    const control = createInlineRenameDraft(() => 'Original', save, onDraft);
    control.change('Original'); await control.commit('explicit');
    expect(save).not.toHaveBeenCalled();
    expect(onDraft).toHaveBeenLastCalledWith(null);
  });
});
