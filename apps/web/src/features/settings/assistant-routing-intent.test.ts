import { describe, expect, it } from 'vitest';
import { AppSettingsSchema, applySettingsPatch } from '@orkeva/shared';
import { assistantModelMembershipIntent, assistantModelPoolScopeIntent } from './assistant-routing-intent';

const custom = (pool: string[]) => AppSettingsSchema.parse({ assistantRouting: {
  allowAutoModelSelection: true, modelPoolScope: 'custom', customModelPool: pool,
} });

describe('assistant routing membership intent', () => {
  it('can replay a second add over either rejection or acknowledgement of the first add', () => {
    const confirmed = custom([]);
    const A = assistantModelMembershipIntent('test/a', true), B = assistantModelMembershipIntent('test/b', true);
    const afterA = applySettingsPatch(confirmed, A(confirmed)!);
    expect(B(confirmed)).toEqual({ assistantRouting: { customModelPool: ['test/b'] } });
    expect(B(afterA)).toEqual({ assistantRouting: { customModelPool: ['test/a', 'test/b'] } });
  });

  it('replays a remove without inheriting or reversing a rejected independent removal', () => {
    const confirmed = custom(['test/a', 'test/b']);
    const A = assistantModelMembershipIntent('test/a', false), B = assistantModelMembershipIntent('test/b', false);
    expect(B(confirmed)).toEqual({ assistantRouting: { customModelPool: ['test/a'] } });
    expect(B(applySettingsPatch(confirmed, A(confirmed)!))).toEqual({ assistantRouting: { customModelPool: [] } });
  });

  it('applies the desired membership idempotently and does not toggle a later authoritative value', () => {
    const add = assistantModelMembershipIntent('test/a', true), remove = assistantModelMembershipIntent('test/a', false);
    expect(add(custom(['test/a', 'test/b']))).toEqual({ assistantRouting: { customModelPool: ['test/a', 'test/b'] } });
    expect(remove(custom(['test/b']))).toEqual({ assistantRouting: { customModelPool: ['test/b'] } });
  });

  it('declines a subordinate scope intent when enabling smart routing was rejected', () => {
    const base = custom([]);
    const choose = assistantModelPoolScopeIntent('defaults_only');
    expect(choose(base)).toEqual({ assistantRouting: { modelPoolScope: 'defaults_only' } });
    expect(choose(applySettingsPatch(base, { assistantRouting: { allowAutoModelSelection: false } }))).toBeNull();
  });

  it('declines a membership change if enabling custom routing was rejected', () => {
    const intent = assistantModelMembershipIntent('test/a', true);
    const base = custom(['test/b']);
    expect(intent(applySettingsPatch(base, { assistantRouting: { modelPoolScope: 'all_enabled_providers' } }))).toBeNull();
    expect(intent(applySettingsPatch(base, { assistantRouting: { allowAutoModelSelection: false } }))).toBeNull();
    expect(base.assistantRouting.customModelPool).toEqual(['test/b']);
  });
});
