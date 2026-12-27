import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { plainPopoverKey } from './anchored-popover';
import { FieldControlLabelContext } from './field-control-labels';
import { ModelPickerPanel, ModelSelect } from './ModelSelect';
import { Select } from './Select';
import type { CatalogModelOption } from '../../subsystems/providers/useModelCatalog';

const testKey = (extra: Partial<KeyboardEvent> = {}) => ({
  key: 'Enter', getModifierState: () => false, ...extra,
}) as KeyboardEvent;

describe('anchored popup keyboard and names', () => {
  it('leaves composition, dead keys, consumed events, and modifier chords to the browser or original owner', () => {
    expect(plainPopoverKey(testKey())).toBe(true);
    expect(plainPopoverKey(testKey(), true)).toBe(false);
    for (const event of [
      testKey({ defaultPrevented: true }), testKey({ isComposing: true }), testKey({ keyCode: 229 }),
      testKey({ key: 'Dead' }), testKey({ key: 'Process' }), testKey({ ctrlKey: true }), testKey({ metaKey: true }),
      testKey({ altKey: true }), testKey({ getModifierState: key => key === 'AltGraph' }),
    ]) expect(plainPopoverKey(event)).toBe(false);
  });

  it('connects a select-only combobox to the visible field label, description and separate chosen value', () => {
    const markup = renderToStaticMarkup(
      <FieldControlLabelContext.Provider value={{ labelledBy: 'field-label', describedBy: 'field-help' }}>
        <Select value="jetbrains" options={[{ value: 'jetbrains', label: 'JetBrains Mono' }]} onChange={vi.fn()} />
      </FieldControlLabelContext.Provider>,
    );
    expect(markup).toContain('role="combobox" aria-haspopup="listbox" aria-labelledby="field-label"');
    const valueId = markup.match(/aria-describedby="([^ "]+) field-help"/)?.[1];
    expect(valueId).toBeDefined();
    expect(markup).toContain('id="' + valueId + '" class="truncate ">JetBrains Mono');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain('aria-activedescendant');
  });

  it('renders an actual model search combobox with a separate grouped listbox and selected option', () => {
    const options: CatalogModelOption[] = [
      { value: 'fixture/bravo', label: 'Bravo', providerId: 'fixture', providerName: 'Fixture Models',
        reasoning: false, vision: false, supportedEfforts: [], defaultEffort: '' },
      { value: 'fixture/delta', label: 'Delta', providerId: 'fixture', providerName: 'Fixture Models',
        reasoning: true, vision: false, supportedEfforts: ['high'], defaultEffort: 'high' },
    ];
    const markup = renderToStaticMarkup(<ModelPickerPanel value="fixture/delta" options={options} onSelect={vi.fn()} />);
    expect(markup).toContain('role="combobox"');
    expect(markup).toContain('aria-autocomplete="list"');
    const listId = markup.match(/aria-controls="([^"]+)"/)?.[1];
    expect(listId).toBeDefined();
    expect(markup).toContain('id="' + listId + '" role="listbox"');
    expect(markup).toContain('role="group" aria-labelledby=');
    expect(markup).toContain('role="option" aria-selected="true" tabindex="-1"');
    expect(markup).toContain('role="option" aria-selected="false" tabindex="-1"');
    expect(markup).toContain('Fixture Models');
  });

  it('keeps unknown saved references distinct from an unset optional or ordinary model picker', () => {
    const missing = 'deleted-provider/previous-model';
    const markup = renderToStaticMarkup(<ModelSelect value={missing} options={[]} allowUnset onChange={vi.fn()} />);
    expect(markup).toContain(missing);
    const absent = renderToStaticMarkup(<ModelSelect value="" options={[]} allowUnset unsetLabel="Explicitly clear" onChange={vi.fn()} />);
    expect(absent).toContain('Explicitly clear');
    expect(absent).not.toContain(missing);
    const allowed = renderToStaticMarkup(<ModelPickerPanel value={missing} options={[]} allowUnset unsetLabel="Explicitly clear" onSelect={vi.fn()} />);
    expect(allowed).toContain(missing);
    expect(allowed).toContain('Explicitly clear');
    expect(allowed.match(/role="option"/g)).toHaveLength(1);
    const required = renderToStaticMarkup(<ModelPickerPanel value={missing} options={[]} onSelect={vi.fn()} />);
    expect(required).toContain(missing);
    expect(required).not.toContain('role="option"');
  });
});
