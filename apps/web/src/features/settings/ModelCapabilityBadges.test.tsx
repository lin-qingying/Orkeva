import type { ProviderModelEntry } from '@orkeva/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { describeModelCapabilities, ModelCapabilityBadges } from './ModelCapabilityBadges';

const capabilities = {
  modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
  capabilities: { reasoning: true, toolCall: false },
  reasoningConfig: { supportedEfforts: ['high'] },
} as Pick<ProviderModelEntry, 'modalities' | 'capabilities' | 'reasoningConfig'>;

describe('passive model capability badges', () => {
  it('gives browsing labels and an optional description without inserting interactive controls', () => {
    const html = renderToStaticMarkup(<ModelCapabilityBadges model={capabilities} chinese={false} />);
    expect(html).toContain('role="img" aria-label="Image input (vision)"');
    expect(html).toContain('aria-label="Reasoning · Efforts: high"');
    expect(html).not.toMatch(/Tool calling|Image generation|<button|tabindex=/);
    expect(describeModelCapabilities(capabilities, true)).toBe('图像输入（视觉）；PDF / 文档输入；深度思考 / 推理 · 强度档位：high');
  });

  it('does not repeat the description as badge names inside an already named action', () => {
    const html = renderToStaticMarkup(<ModelCapabilityBadges model={capabilities} chinese={false} decorative />);
    expect(html).not.toContain('aria-label=');
    expect(html).not.toContain('role="img"');
  });
});
