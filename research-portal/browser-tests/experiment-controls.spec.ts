import { test, expect } from '@playwright/test';
const harness = `http://127.0.0.1:${process.env.EXACTH2O_HARNESS_PORT || '5178'}/browser-tests/experiment-controls-harness.html`;

for (const group of [{ name: 'Control', old: 30 }, { name: 'Drought', old: 10 }]) {
  test(`${group.name} requires confirmation after the checkmark`, async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => { if (/\.supabase\.co\/|\/rest\/v1\/|\/functions\/v1\//.test(request.url())) requests.push(request.url()); });
    await page.goto(harness);
    const pill = page.getByRole('slider', { name: `${group.name} target`, exact: true });
    await pill.focus(); await page.keyboard.press('ArrowUp');
    await expect(page.getByLabel('Applied targets')).toContainText(`${group.name} ${group.old}%`);
    await page.getByRole('button', { name: `Apply ${group.old + 1}% target to 1 pot`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Change ${group.name} target?` });
    await expect(dialog).toBeVisible();
    await expect(page.getByLabel('Applied targets')).toContainText(`${group.name} ${group.old}%`);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(pill).toHaveAttribute('aria-valuenow', String(group.old));
    await pill.focus(); await page.keyboard.press('ArrowUp');
    await page.getByRole('button', { name: `Apply ${group.old + 1}% target to 1 pot`, exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirm target', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel('Applied targets')).toContainText(`${group.name} ${group.old + 1}%`);
    expect(requests).toEqual([]);
  });
}

test('calibration reference handles keep independent scopes at the same VWC', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (request.url().includes('supabase.co')) requests.push(request.url()); });
  await page.goto(harness + '?references');
  const control = page.getByRole('slider', { name: 'Control target', exact: true });
  const drought = page.getByRole('slider', { name: 'Drought target', exact: true });
  await expect(page.getByLabel('Applied targets')).toHaveText('10% reference');
  await control.focus();
  await control.press('ArrowUp');
  await page.getByRole('button', {name: 'Apply 11% target to 1 pot'}).click();
  const dialog = page.getByRole('dialog', {name: 'Change Control reference?'});
  await expect(dialog).toContainText('Pot 66');
  await dialog.getByRole('button', {name: 'Confirm target'}).click();
  await expect(control).toHaveAttribute('aria-valuenow', '11');
  await expect(drought).toHaveAttribute('aria-valuenow', '10');
  await expect(page.getByLabel('Applied targets')).toContainText('Drought 10% reference');
  expect(requests).toEqual([]);
});

test('range pills stay beneath the slider and work on long experiments at mobile width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(harness);
  const presets = page.getByRole('group', { name: 'Time range', exact: true });
  await expect(presets.getByRole('button', { name: 'Entire experiment', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await presets.getByRole('button', { name: '24h', exact: true }).click();
  const start = page.getByRole('slider', { name: 'Start time', exact: true });
  expect(Number(await start.getAttribute('aria-valuenow'))).toBeGreaterThan(99);
  await expect(presets.getByRole('button', { name: '24h', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Next reading', exact: true }).click();
  await expect(presets.getByRole('button', { name: '24h', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await presets.getByRole('button', { name: '7d', exact: true }).click();
  await expect(presets.getByRole('button', { name: '7d', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await presets.boundingBox())!.y).toBeGreaterThan((await start.boundingBox())!.y);
  await presets.getByRole('button', { name: 'Entire experiment', exact: true }).click();
  await expect(start).toHaveAttribute('aria-valuenow', '0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('experiment loading pages past the server limit and can retry a failed read', async ({ page }) => {
  let fail = true;
  let pages = 0;
  await page.route('**/rest/v1/**', async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith('/sensor_readings')) { await route.fulfill({ json: [] }); return; }
    if (fail) { await route.fulfill({ status: 503, json: { message: 'Read unavailable' } }); return; }
    pages++;
    const before = Number(url.searchParams.get('or')?.match(/id\.lt\.(\d+)/)?.[1] ?? 1204);
    const data = Array.from({ length: 1203 }, (_, i) => ({ id: 1203 - i, event_id: `test:${i}`, pairing_name: 'Pot65', sensor_key: 'sensor:65', raw_value: 200, calibrated_value: 30, temperature: 22, electrical_conductivity: 1, device_recorded_at: '2026-01-01T00:00:00Z', server_received_at: '2026-01-01T00:00:00Z' })).filter(row => row.id < before).slice(0, 1000);
    await route.fulfill({ json: data });
  });
  await page.goto(`${harness}?history`);
  await expect(page.getByRole('alert')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByLabel('Reading count')).toHaveText('1203');
  expect(pages).toBe(2);
});

test('assembled demo retains time range, saved views, Record, and responsive navigation', async ({ page }) => {
  await page.goto('/demo?experiment=experiment-2');
  const presets = page.getByRole('group', { name: 'Time range', exact: true });
  await expect(presets).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Portal', exact: true })).toHaveCount(0);
  await expect(page.locator('summary').filter({ hasText: /^History$/ })).toHaveCount(0);
  await expect(page.getByText('Experiment details', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Measurement status' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Experiment sections' })).toHaveCount(0);
  await expect(page.getByText('Pot readings', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Visible traces', { exact: true })).toHaveCount(0);
  await presets.getByRole('button', { name: '3d', exact: true }).click();
  await expect(presets.getByRole('button', { name: '3d', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Watering', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Watering', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Time range', exact: true }).getByRole('button', { name: '3d', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'VWC', exact: true }).click();
  await expect(page.getByRole('button', { name: 'VWC', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await presets.getByRole('button', { name: 'Entire experiment', exact: true }).click();
  await expect(presets.getByRole('button', { name: 'Entire experiment', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('link', { name: 'Experiment history', exact: true }).click();
  await expect(page).toHaveURL(/tab=record/);
  await page.getByText('More', { exact: true }).click();
  await page.getByRole('link', { name: 'Back to traces', exact: true }).click();
  await expect(page.getByRole('button', { name: 'VWC', exact: true })).toBeVisible();
  for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const pots = page.locator('.px-pots-panel');
    const toggle = page.getByRole('button', { name: 'Pots', exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(pots).toBeHidden();
    await expect.poll(async () => {
      const [toggleBox, modeBox] = await Promise.all([toggle.boundingBox(), page.getByRole('button', { name: 'VWC', exact: true }).boundingBox()]);
      return toggleBox && modeBox ? Math.abs(toggleBox.y + toggleBox.height / 2 - modeBox.y - modeBox.height / 2) : Infinity;
    }).toBeLessThan(3);
    await page.screenshot({ path: test.info().outputPath(`compact-traces-${viewport.width}.png`), fullPage: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(pots.locator('.px-trace-row')).toHaveCount(24);
    expect(await pots.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    const chip = pots.locator('.px-trace-row').first();
    const visibility = chip.getByRole('button');
    await visibility.click();
    await expect(visibility).toHaveAttribute('aria-pressed', 'false');
    await expect(toggle).toContainText('23 shown');
    await visibility.click();
    await expect(toggle).toContainText('24 shown');
    const detail = chip.getByRole('link');
    const chipBox = await chip.boundingBox();
    const detailBox = await detail.boundingBox();
    expect(detailBox!.x + detailBox!.width).toBeLessThanOrEqual(chipBox!.x + chipBox!.width);
    await detail.click();
    await expect(page.getByRole('complementary', { name: 'Pot inspector', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close pot details', exact: true }).click();
    await expect(visibility).toHaveAttribute('aria-pressed', 'true');
    await expect(pots.getByRole('combobox', { name: 'Saved view' })).toBeHidden();
    await pots.getByText('Saved views', { exact: true }).click();
    await expect(pots.getByRole('combobox', { name: 'Saved view' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pots.getByRole('combobox', { name: 'Saved view' })).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Export', exact: true }).first().click();
    await expect(page.getByRole('dialog', { name: 'Export experiment' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.screenshot({ path: test.info().outputPath(`expanded-pots-${viewport.width}.png`), fullPage: true });
    await toggle.click();
    await expect(pots).toBeHidden();
    await page.getByRole('button', { name: 'Expand graph', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Close expanded graph', exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(pots).toBeVisible();
    await toggle.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Expand graph', exact: true })).toBeFocused();
  }
  await page.getByRole('link', { name: '← Home', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Drought response', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Recovery after drought', exact: true })).toBeVisible();
  const websiteHome = page.getByRole('link', { name: 'ExactH2O website home', exact: true });
  await expect(websiteHome).toHaveAttribute('href', '/');
  await websiteHome.click();
  await expect(page).toHaveURL(new URL('/', page.url()).href);
});
