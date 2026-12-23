import { expect, test } from '@playwright/test';

// The replay page is TypeScript, so it is served by the Vite harness, not the static preview.
const replay = (query: string) => `http://127.0.0.1:${process.env.EXACTH2O_HARNESS_PORT || '5178'}/browser-tests/autopair-replay.html${query}`;

// The AutoPair screen on the real December 1 readings. No server or controller is involved.
test('the replay ends with seven matched pots and one mark per opening', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(replay('?play=0'));
  const progress = page.getByRole('region', { name: 'AutoPair progress' });
  await expect(progress.getByText('7/12 paired')).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Pot 6, paired to D30GQN2D:F' })).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Pot 8, not tested' })).toBeVisible();
  await expect(page.getByRole('group', { name: /Change in VWC \(points\) for 85 sensors/ })).toBeVisible();
  await page.getByRole('button', { name: 'Entire experiment', exact: true }).click();
  await expect(page.locator('.trace-time-mark.is-opening')).toHaveCount(12);
  await progress.getByRole('button', { name: /^Pot 6,/ }).click();
  await expect(page.getByText(/Pot 6 · .*Manual hold/)).toBeVisible();
  await expect(page.getByText('Irrigation', { exact: true })).toBeVisible();
});

// A run always finishes. The pots that did not pair are listed with the reason, and nothing is locked.
for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`a finished run at ${width}px shows the paired and the flagged pots`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(replay('?state=missed'));
    const progress = page.getByRole('region', { name: 'AutoPair progress' });
    await expect(progress.getByText('7/12 paired')).toBeVisible();
    await expect(progress.getByText('5 flagged')).toBeVisible();
    const list = progress.getByRole('list', { name: 'Flagged pots' });
    await expect(list.getByRole('listitem')).toHaveText(['Pot 8No VWC rise', 'Pot 9Multiple probes rose', 'Pot 10Sensor conflict', 'Pot 11Sensor conflict', 'Pot 12Missing reading from D30GQN2E:J']);
    await expect(page.locator('body')).not.toContainText(/stopped|blocked|locked|paused/i);
    await progress.getByRole('button', { name: 'Retry 5 pots' }).click();
    await expect(page).toHaveTitle('retry {}');
    await progress.getByRole('button', { name: 'Continue with 7 pots' }).click();
    await expect(page).toHaveTitle('apply {"matched":true}');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  // A valve whose close was not confirmed ends the run. No button waters another pot before that one is tested by name.
  test(`a valve in doubt at ${width}px is tested again by name before anything else`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(replay('?state=flagged'));
    const progress = page.getByRole('region', { name: 'AutoPair progress' });
    await expect(progress.getByText('7/12 paired')).toBeVisible();
    await expect(progress.getByRole('list', { name: 'Flagged pots' }).getByRole('listitem'))
      .toHaveText(['Pot 8No VWC rise', 'Pot 9Multiple probes rose', 'Pot 10Valve close not confirmed', '2 potsNot tested']);
    await expect(progress.getByRole('button', { name: 'Pot 10, flagged, Valve close not confirmed' })).toBeVisible();
    await expect(progress.getByRole('button', { name: /^(Retry|Resume)/ })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(/stopped|blocked|locked|paused/i);
    await progress.getByRole('button', { name: 'Test pot 10 again' }).click();
    await expect(page).toHaveTitle('retry {"repulse":[10]}');
    await progress.getByRole('button', { name: 'Continue with 7 pots' }).click();
    await expect(page).toHaveTitle('apply {"matched":true}');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('a delayed reading stays visible without inflating the number of retry pulses', async ({page}) => {
  await page.setViewportSize({width:375, height:812});
  await page.goto(replay('?state=held'));
  const progress = page.getByRole('region', {name:'AutoPair progress'});
  await expect(progress.getByText(/4 readings are on hold/)).toBeVisible();
  await expect(progress.getByRole('button',{name:'Retry pot 8'})).toBeVisible();
  await expect(progress.getByRole('button',{name:'Retry 5 pots'})).toHaveCount(0);
  await expect(progress.getByRole('button',{name:'Continue with 7 pots'})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
