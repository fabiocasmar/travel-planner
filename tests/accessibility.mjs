import assert from 'node:assert/strict';

export async function focused(control) {
  await control.waitFor();
  // A modal's close event is delivered on the next browser task.
  await control.and(control.page().locator(':focus')).waitFor({ timeout: 2500 });
}

export async function keyboardTarget(page, target) {
  await target.waitFor();
  for (let i = 0; i < 100; i++) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail('Not reachable by Tab: ' + target);
}

// Read the browser tree, including computed relations and invalid states,
// independently of any attributes that the application set on the element.
export async function treeNode(page, role, name) {
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send('Accessibility.getFullAXTree');
    const node = nodes.find(item => !item.ignored && item.role?.value === role && item.name?.value === name);
    assert.ok(node, 'No accessible ' + role + ' named ' + name);
    return {
      description: node.description?.value,
      properties: Object.fromEntries(node.properties.map(item => [item.name, item.value.value])),
    };
  } finally {
    await session.detach();
  }
}

export async function fits(page) {
  const issues = await page.evaluate(() => {
    const failed = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth + 1) failed.push('page overflow ' + root.scrollWidth);
    const scope = document.querySelector('dialog[open]:last-of-type') ?? document;
    if (scope.scrollWidth > scope.clientWidth + 1) failed.push('dialog overflow ' + scope.scrollWidth);
    for (const node of scope.querySelectorAll('button,input,select,textarea,summary,a[href]')) {
      if (!node.getClientRects().length || node.closest('[inert]')) continue;
      const details = node.closest('details:not([open])');
      if (details && !details.querySelector(':scope > summary')?.contains(node)) continue;
      const target = node.matches('input[type=checkbox],input[type=radio]') ? node.closest('label') : node;
      const label = node.getAttribute('aria-label') || node.name || node.textContent.slice(0, 30) || node.tagName;
      const size = target.getBoundingClientRect();
      if (size.width < 43.9 || size.height < 43.9) failed.push('small ' + label);
      if (size.x < -1 || size.right > innerWidth + 1) failed.push('outside ' + label);
      if (node.matches('button') && node.scrollWidth > node.clientWidth + 1) failed.push('clipped ' + label);
    }
    return failed;
  });
  assert.deepEqual(issues, []);
}

export async function scale(page, mode = 'text') {
  await page.setViewportSize({ width: mode === 'zoom' ? 640 : 320, height: mode === 'zoom' ? 1200 : 600 });
  await page.evaluate(mode => {
    document.documentElement.style.fontSize = mode === 'text' ? '200%' : '';
    document.documentElement.style.zoom = mode === 'zoom' ? '2' : '';
  }, mode);
  await fits(page);
}

function contrast(fg, bg) {
  const luminance = color => color.match(/\d+/g).slice(0, 3).reduce((sum, value, i) => {
    const s = Number(value) / 255;
    return sum + (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
  }, 0);
  const [light, dark] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (light + .05) / (dark + .05);
}

export async function visibleFocus(node) {
  await focused(node);
  const data = await node.evaluate(el => {
    const style = getComputedStyle(el);
    let parent = el.parentElement;
    while (parent && getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { outline: style.outlineColor, width: parseFloat(style.outlineWidth), text: style.color,
      border: style.borderColor, bg: style.backgroundColor, adjacent: getComputedStyle(parent).backgroundColor,
      field: el.matches('input,select,textarea'), top: rect.top, bottom: rect.bottom, hit: hit?.tagName, unobscured: hit === el || el.contains(hit) };
  });
  assert.ok(data.unobscured, 'Focused control is covered ' + JSON.stringify(data));
  assert.ok(data.width >= 2 && contrast(data.outline, data.adjacent) >= 3, JSON.stringify(data));
  assert.ok(contrast(data.text, data.bg === 'rgba(0, 0, 0, 0)' ? data.adjacent : data.bg) >= 4.5);
  if (data.field) assert.ok(contrast(data.border, data.adjacent) >= 3, 'Field border contrast');
}
