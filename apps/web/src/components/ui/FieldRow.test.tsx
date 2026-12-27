import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Input, Textarea } from './Input';
import { FieldRow } from './SectionCard';
import { Select } from './Select';
import { EditorForm } from './EditorForm';
import { Switch } from './Switch';

function labelReferences(html: string) {
  const button = html.match(/<(?:button|input|textarea)\b[^>]+>/)?.[0] ?? '';
  return {
    label: button.match(/aria-labelledby="([^"]+)"/)?.[1],
    description: button.match(/aria-describedby="([^"]+)"/)?.[1],
  };
}

describe('visible settings field label and description', () => {
  it('gives the shared switch its visible row name and help, retaining native switch state', () => {
    const html = renderToStaticMarkup(<FieldRow label="Reduce motion" description="Use fewer animations"
      control={<Switch checked={false} onChange={() => {}} />} />);
    const { label, description } = labelReferences(html);
    expect(html).toMatch(/role="switch" aria-checked="false"/);
    expect(label).toBeDefined();
    expect(description).toBeDefined();
    expect(html).toContain('id="' + label + '"');
    expect(html).toContain('>Reduce motion</div>');
    expect(html).toContain('id="' + description + '"');
    expect(html).toContain('>Use fewer animations</div>');
  });

  it.each([<Input key="input" />, <Textarea key="textarea" />])('links a native field to its row with no duplicate hidden label', control => {
    const html = renderToStaticMarkup(<FieldRow label="Proxy URL" control={control} />);
    const references = labelReferences(html);
    expect(references.label).toBeDefined();
    expect(references.description).toBeUndefined();
    expect(html).toContain('id="' + references.label + '"');
  });

  it('uses native disabled selection and read-only text semantics in a pending editor', () => {
    const html = renderToStaticMarkup(<EditorForm pending>
      <FieldRow label="Choice" control={<Select disabled value="a" options={[{value:'a',label:'A'}]} onChange={() => {}} />} />
      <Input readOnly value="Submitted draft" /><Textarea readOnly value="Memo" />
    </EditorForm>);
    expect(html).toMatch(/<form[^>]*aria-busy="true"/);
    expect(html).toMatch(/<button[^>]*role="combobox"[^>]*disabled=""[^>]*aria-expanded="false"/);
    expect(html).toMatch(/<input[^>]*readOnly=""[^>]*value="Submitted draft"/);
    expect(html).toMatch(/<textarea[^>]*readOnly=""/);
  });

  it('does not override an explicit name on a contained control', () => {
    const html = renderToStaticMarkup(<FieldRow label="Generic control"
      control={<Switch checked aria-label="Specific preference" aria-describedby="actual-help" onChange={() => {}} />} />);
    expect(html).toContain('aria-label="Specific preference"');
    expect(labelReferences(html)).toEqual({ label: undefined, description: 'actual-help' });
  });
});
