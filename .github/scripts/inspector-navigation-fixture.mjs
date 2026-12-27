import assert from 'node:assert/strict';

/** A cramped ordinary inspector may deliberately become the active surface.
 * The shell's real, visible navigation switch restores the existing task
 * list; never click through an obscuring inspector or simulate a keyboard
 * action to bypass its pointer geometry. */
export async function revealInspectorTaskNavigation(page, locale, { required = false } = {}) {
  const zh = locale === 'zh-CN';
  const toggle = page.getByRole('button', { name: zh ? '显示任务导航' : 'Show task navigation', exact: true });
  if (!(await toggle.isVisible())) {
    assert(!required, 'covering ordinary inspector must expose its shell-owned navigation switch');
    return false;
  }
  const nav = page.locator('#workbench-sidebar-navigation');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert(await nav.evaluate(element => element.inert), 'covered sidebar controls remain interactive');
  const point = await toggle.evaluate(el => {
    const box = el.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    return { x, y, hit: el.contains(document.elementFromPoint(x,y)), touch: matchMedia('(pointer: coarse)').matches };
  });
  assert(point.hit, 'show task navigation switch is itself covered');
  if (point.touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  const back = page.getByRole('button', { name: zh ? '返回详情' : 'Return to details', exact: true });
  await back.waitFor();
  assert.equal(await back.getAttribute('aria-expanded'), 'true');
  assert.equal(await nav.evaluate(element => element.inert), false);
  return true;
}
