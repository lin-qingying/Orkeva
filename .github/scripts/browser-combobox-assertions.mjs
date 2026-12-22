import assert from 'node:assert/strict';

const focused = async (page, target) => page.waitForFunction(
  element => element === document.activeElement, await target.elementHandle());

export async function expectComboboxOption(page, cdp, { input, list, result, name, queryName }) {
  const optionId = await result.getAttribute('id');
  assert(optionId, 'visible combobox option has no element ID');
  await page.waitForFunction(({ element, optionId }) =>
    element.getAttribute('aria-activedescendant') === optionId, { element: await input.elementHandle(), optionId });
  await focused(page, input);
  const listId = await list.getAttribute('id');
  assert(listId, 'controlled listbox must have an ID');
  assert.equal(await input.getAttribute('aria-controls'), listId);
  assert.equal(await input.getAttribute('aria-expanded'), 'true');
  assert.equal(await result.getAttribute('aria-selected'), 'true');
  assert.equal(await result.getAttribute('tabindex'), '-1');
  assert.equal(await list.locator('[role=option][aria-selected=true]').count(), 1);

  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId: comboboxNode } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[role=combobox][aria-controls=' + JSON.stringify(listId) + ']' });
  const { nodeId: optionNode } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[id=' + JSON.stringify(optionId) + ']' });
  assert(comboboxNode && optionNode, 'the active search anchors do not exist in Chromium DOM');
  const { node: optionDom } = await cdp.send('DOM.describeNode', { nodeId: optionNode });
  const { nodes: [comboboxAX] } = await cdp.send('Accessibility.getPartialAXTree', {
    nodeId: comboboxNode, fetchRelatives: false,
  });
  const { nodes: [optionAX] } = await cdp.send('Accessibility.getPartialAXTree', {
    nodeId: optionNode, fetchRelatives: false,
  });
  const property = (node, label) => node.properties?.find(prop => prop.name === label)?.value;
  assert.deepEqual([comboboxAX.ignored, comboboxAX.role?.value, comboboxAX.name?.value], [false, 'combobox', queryName]);
  assert.equal(property(comboboxAX, 'focused')?.value, true, 'Chromium AX exposed focus on a result instead of the text field');
  assert(property(comboboxAX, 'activedescendant')?.relatedNodes?.some(node => node.backendDOMNodeId === optionDom.backendNodeId),
    'Chromium AX active descendant did not identify the same selected option');
  assert.deepEqual([optionAX.ignored, optionAX.role?.value, optionAX.name?.value], [false, 'option', name]);
  assert.equal(property(optionAX, 'selected')?.value, true, 'Chromium AX did not expose the active result as selected');
}
