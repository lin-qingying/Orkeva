import { describe, expect, it } from 'vitest';
import { canonicalGestureExpression, gestureConflictKind, parseGestureExpression } from './gesture-expression';

describe('gesture expression grammar', () => {
  it.each([
    ['', ''],
    [' mod + b ', 'Mod+B'],
    ['alt+shift+mod+/', 'Mod+Shift+Alt+/'],
    ['DoubleShift', 'Tap:2:Shift'],
    ['Double:f', 'Tap:2:F'],
    ['tap:03:space', 'Tap:3:Space'],
    ['seq:Mod+k >> Ctrl+Code:keyC', 'Seq:Mod+K>>Ctrl+Code:KeyC'],
    ['mod+mouse:middle', 'Mod+Mouse:Middle'],
    ['seq:a >> mouse:back', 'Seq:A>>Mouse:Back'],
    ['rightcontrol+numpadenter', 'RightCtrl+NumpadEnter'],
    ['k+j', 'J+K'],
    ['up:shiftleft', 'Up:LeftShift'],
    ['repeat:down', 'Repeat:ArrowDown'],
    ['repeat:arrowdown', 'Repeat:ArrowDown'],
    ['hold:0500:space', 'Hold:500:Space'],
    ['+', 'Plus'],
    ['>', 'GreaterThan'],
    ['é', 'É'],
  ])('canonicalizes %j as %j', (raw, expected) => {
    expect(canonicalGestureExpression(raw)).toBe(expected);
  });

  it.each([
    ' ', 'J+J', 'J++K', 'Seq:Mod+K', 'Seq:A>>>>B', 'Seq:A>>Up:B',
    'Up:', 'Tap:0:A', 'Tap:999:A', 'Tap:2:A+B', 'Mouse:Left', 'Mouse:Middle+Mouse:Right',
    'A+Mouse:Right', 'Hold:49:A', 'Hold:10001:A', 'Code:', 'Code:keyAA', 'Dead', 'not a key',
  ])('rejects malformed or unsupported %j', (raw) => {
    expect(parseGestureExpression(raw)).toBeNull();
  });
});


describe('semantic gesture conflicts', () => {
  it.each([
    ['Mod+K', 'Ctrl+K', 'other', 'exact'],
    ['Mod+K', 'Ctrl+K', 'mac', null],
    ['Ctrl+K', 'LeftCtrl+K', 'other', 'exact'],
    ['LeftCtrl+K', 'RightCtrl+K', 'other', null],
    ['Code:ControlLeft+K', 'LeftCtrl+K', 'other', 'exact'],
    ['Mod+K', 'Seq:Ctrl+K>>F', 'other', 'prefix'],
    ['Seq:Ctrl+K>>F', 'Seq:Mod+K>>S', 'other', null],
    ['Tap:2:Shift', 'Tap:3:Shift', 'other', 'prefix'],
    ['Hold:500:A', 'A', 'other', 'phase'],
    ['Up:Ctrl+K', 'Ctrl+K', 'other', null],
    ['J', 'J+K', 'other', 'order'],
    ['Ctrl+J', 'Mod+J+K', 'other', 'order'],
    ['J', 'K+L', 'other', null],
    ['Code:KeyJ', 'J+K', 'other', 'layout'],
    ['Up:F8', 'Seq:F8>>F9', 'other', 'release'],
    ['Up:F8', 'Seq:F7>>F8', 'other', null],
    ['Hold:500:F8', 'Seq:F8>>F9', 'other', 'phase'],
    ['Code:KeyA', 'Q', 'other', 'layout'],
    ['Code:KeyA', 'Code:KeyQ', 'other', null],
    ['NumpadEnter', 'Enter', 'other', 'exact'],
    ['NumpadEnter', 'Code:Enter', 'other', null],
    ['Code:Backspace', 'Delete', 'other', null],
  ] as const)('classifies %s and %s on %s as %s', (a, b, platform, expected) => {
    expect(gestureConflictKind(a, b, platform)).toBe(expected);
    expect(gestureConflictKind(b, a, platform)).toBe(expected);
  });
});
