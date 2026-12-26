import { createAcknowledgedFieldDraft, type AcknowledgedFieldDraft } from './acknowledged-field-draft';

/** Keep exact edit text through a rejected acknowledgement; the write owner
 * validates the live record and trims only the mutation payload. */
export function createInlineRenameDraft(read: () => string | undefined, save: (text: string) => Promise<boolean>,
  onDraft: (draft: AcknowledgedFieldDraft | null) => void) {
  return createAcknowledgedFieldDraft({ readAuthority: () => read() ?? '',
    parse: text => text, format: text => text, save, onDraft });
}
