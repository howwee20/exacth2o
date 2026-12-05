import { expect, test } from '@playwright/test';

// The replay page is TypeScript, so it is served by the Vite harness, not the static preview.
const replay = (query: string) => `http://127.0.0.1:${process.env.EXACTH2O_HARNESS_PORT || '5178'}/browser-tests/autopair-replay.html${query}`;

// The AutoPair screen on the real December 1 readings. No server or controller is involved.
test('the replay ends with seven matched pots and one mark per opening', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(replay('?play=0'));
  const progress = page.getByRole('region', { name: 'AutoPair progress' });
  await expect(progress.getByText('7/12 matched')).toBeVisible();
  await expect(progress.getByText('10 s per pot')).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Pot 6, matched to D30GQN2D:F' })).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Pot 8, not tested' })).toBeVisible();
  await expect(page.getByRole('group', { name: /Change in VWC \(points\) for 85 sensors/ })).toBeVisible();
  await page.getByRole('button', { name: 'Entire experiment', exact: true }).click();
  await expect(page.locator('.trace-time-mark.is-opening')).toHaveCount(12);
  await progress.getByRole('button', { name: /^Pot 6,/ }).click();
  await expect(page.getByText(/Pot 6 · .*Manual hold/)).toBeVisible();
  await expect(page.getByText('Irrigation', { exact: true })).toBeVisible();
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`a pause at ${width}px asks twice before any water`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(replay('?state=paused'));
    const progress = page.getByRole('region', { name: 'AutoPair progress' });
    await expect(progress.getByText('Paused at pot 8')).toBeVisible();
    await progress.getByRole('button', { name: 'Skip to pot 9' }).click();
    await expect(page).toHaveTitle('AutoPair replay · ExactH2O');
    await progress.getByRole('button', { name: 'Cancel' }).click();
    await progress.getByRole('button', { name: 'Water pot 8 again' }).click();
    await expect(page).toHaveTitle('AutoPair replay · ExactH2O');
    await progress.getByRole('button', { name: 'Confirm 10 s on pot 8' }).click();
    await expect(page).toHaveTitle('retry {"skip":[]}');
    await progress.getByRole('button', { name: 'Skip to pot 9' }).click();
    await progress.getByRole('button', { name: 'Confirm 10 s on pot 9' }).click();
    await expect(page).toHaveTitle('retry {"skip":[8]}');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('a sensor that stops answering can be left out in one step, with no water', async ({ page }) => {
  await page.goto(replay('?state=sensor'));
  const progress = page.getByRole('region', { name: 'AutoPair progress' });
  await expect(progress.getByText(/D30GQN2E:J stopped giving readings/)).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Continue at pot 8' })).toBeVisible();
  await progress.getByRole('button', { name: 'Continue without D30GQN2E:J' }).click();
  await expect(page).toHaveTitle('leave_out {"keys":["D30GQN2E:J"]}');
});
