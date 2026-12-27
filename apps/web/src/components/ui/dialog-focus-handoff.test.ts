import { describe, expect, it } from 'vitest';
import { offerDialogFocusHandoff, takeDialogFocusHandoff } from './dialog-layer';

function context() {
  const body = {};
  const field = {};
  const doc = { body, activeElement: field } as unknown as Document;
  const from = { ownerDocument: doc, contains: (target: unknown) => target === field } as unknown as HTMLElement;
  const opener = { ownerDocument: doc, isConnected: true } as HTMLElement;
  const focus = (element: object) => { Object.assign(doc, { activeElement: element }); };
  return { body: body as HTMLElement, field, doc, from, opener, focus };
}

describe('shared dialog replacement focus', () => {
  it('hands off the real opener once rather than the outgoing input', () => {
    const { doc, from, opener, body, focus } = context();
    offerDialogFocusHandoff(from, opener, true);
    focus(body);
    expect(takeDialogFocusHandoff(doc)).toEqual({ opener, awaitOpener: true });
    expect(takeDialogFocusHandoff(doc)).toBeUndefined();
  });

  it('retains the return target when the successor already autofocuses its input', () => {
    const { doc, from, opener, focus } = context();
    const newInput = {};
    const destination = { contains: (target: unknown) => target === newInput } as HTMLElement;
    offerDialogFocusHandoff(from, opener, false);
    focus(newInput);
    expect(takeDialogFocusHandoff(doc, destination)).toEqual({ opener, awaitOpener: false });
  });

  it('expires at the end of the current commit even if no successor appeared', async () => {
    const { doc, from, opener } = context();
    offerDialogFocusHandoff(from, opener, false);
    await Promise.resolve();
    expect(takeDialogFocusHandoff(doc)).toBeUndefined();
  });

  it('lets deliberate new focus win and discards the old potential handoff', () => {
    const { doc, from, opener, body, focus } = context();
    offerDialogFocusHandoff(from, opener, false);
    focus({});
    expect(takeDialogFocusHandoff(doc)).toBeUndefined();
    focus(body);
    expect(takeDialogFocusHandoff(doc)).toBeUndefined();
  });

  it('does not invent a trigger from the document body or a removed element', () => {
    const { doc, from, opener, body } = context();
    offerDialogFocusHandoff(from, body, false);
    expect(takeDialogFocusHandoff(doc)).toBeUndefined();
    offerDialogFocusHandoff(from, opener, false);
    Object.assign(opener, { isConnected: false });
    expect(takeDialogFocusHandoff(doc)).toBeUndefined();
  });
});
