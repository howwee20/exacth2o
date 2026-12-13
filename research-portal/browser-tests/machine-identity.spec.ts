import { expect, test, type Page } from '@playwright/test';

// A machine's Home card carries its own name and a bar of its own colour. A researcher or administrator on the
// machine can change both from the card; everyone else sees them. Nothing here reaches a controller.
const rhee = '22222222-2222-4222-8222-222222222222';
const bench = 'ef09cfa5-2efe-49bb-b628-3272300092f7';
const user = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'field@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const now = new Date().toISOString();

async function open(page: Page, options: { colours?: boolean; refuse?: boolean } = {}) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: user.id, role: 'authenticated', aud: 'authenticated', exp })).toString('base64url')}.test`;
  await page.addInitScript(({ token, user, exp }) => localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })), { token, user, exp });
  const saves: Record<string, unknown>[] = [];
  const projects = [{ id: bench, name: '4 Pot Testbed', accent_color: null as string | null }, { id: rhee, name: 'Rhee Lab', accent_color: '#0a84ff' as string | null }];
  const study = (name: string, pots: number) => ({ id: `${name}-id`, slug: name.toLowerCase().replace(/\W+/g, '-'), name, mode: 'controlled', status: 'active', watering_state: 'off', started_at: now, ended_at: null,
    pairing_names: Array.from({ length: pots }, (_, i) => `Zone1-Pot${i + 1}`), assignments: [], recording_state: 'recording', recording_pauses: [], recording_stopped_at: null });
  await page.route('https://*.supabase.co/**', async route => {
    const req = route.request(), url = new URL(req.url()), endpoint = url.pathname.split('/').pop();
    let data: unknown = [];
    switch (endpoint) {
      case 'user': data = user; break;
      // A researcher on the testbed, and someone who may only look on Rhee.
      case 'portal_access': data = [{ project_id: bench, role: 'researcher', access_scope: 'project', email: user.email, created_at: now }, { project_id: rhee, role: 'viewer', access_scope: 'project', email: user.email, created_at: now }]; break;
      case 'projects': data = options.colours === false ? projects.map(({ id, name }) => ({ id, name })) : projects; break;
      case 'devices': data = [{ id: 'bench-device' }]; break;
      case 'portal_experiment_catalog': data = [study('Testbed sync check', 4), study('Drought trial', 2)]; break;
      case 'set_machine_identity': {
        const body = req.postDataJSON(); saves.push(body);
        if (options.refuse) return route.fulfill({ status: 403, json: { code: '42501', message: 'Researcher or administrator access needed' } });
        const project = projects.find(item => item.id === body.target_project_id)!;
        if (body.new_name) project.name = body.new_name;
        if (body.new_color) project.accent_color = body.new_color;
        data = [project]; break;
      }
      case 'device_runtime_state': case 'latest_device_state': case 'commissioning_sessions': data = null; break;
      default: if (req.method() === 'POST' && /control-command|manual-hold/.test(url.pathname)) throw Error('Unexpected controller write');
    }
    await route.fulfill({ json: data, headers: { 'content-range': '*/0' } });
  });
  await page.goto('/portal?project=' + bench);
  return saves;
}

test('a researcher renames a machine and gives it a colour from its Home card', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  const saves = await open(page);
  const card = page.getByRole('group', { name: '4 Pot Testbed', exact: true });
  await expect(card).toBeVisible();

  // Any colour: the bar is the browser's own picker.
  await card.getByLabel('4 Pot Testbed color').fill('#ff9500');
  await expect(card.locator('.px-machine-bar')).toHaveCSS('background-color', 'rgb(255, 149, 0)');
  expect(saves).toEqual([{ target_project_id: bench, new_name: null, new_color: '#ff9500' }]);

  await card.getByRole('button', { name: 'Rename 4 Pot Testbed' }).click();
  const input = page.getByLabel('Machine name');
  await expect(input).toBeFocused();
  await input.fill('  Greenhouse   2 ');
  await input.press('Enter');
  const renamed = page.getByRole('group', { name: 'Greenhouse 2', exact: true });
  await expect(renamed.getByRole('link', { name: /^Greenhouse 2 system health/ })).toBeVisible();
  expect(saves[1]).toEqual({ target_project_id: bench, new_name: 'Greenhouse 2', new_color: null });
  await expect(renamed.locator('.px-machine-bar')).toHaveCSS('background-color', 'rgb(255, 149, 0)');

  // Escape leaves the name alone, and an unchanged name is not sent.
  await renamed.getByRole('button', { name: 'Rename Greenhouse 2' }).click();
  await page.getByLabel('Machine name').fill('Something else');
  await page.getByLabel('Machine name').press('Escape');
  await renamed.getByRole('button', { name: 'Rename Greenhouse 2' }).click();
  await page.getByLabel('Machine name').press('Enter');
  await expect(renamed.getByRole('link', { name: /^Greenhouse 2 system health/ })).toBeVisible();
  expect(saves).toHaveLength(2);

  // Someone who may only look sees the colour and cannot change it or the name.
  const other = page.getByRole('group', { name: 'Rhee Lab', exact: true });
  await expect(other.locator('.px-machine-bar')).toHaveCSS('background-color', 'rgb(10, 132, 255)');
  await expect(other.getByRole('button', { name: /^Rename/ })).toHaveCount(0);
  await expect(other.locator('input[type=color]')).toHaveCount(0);

  const output = process.env.MACHINE_IDENTITY_SCREENSHOT;
  await renamed.getByRole('link', { name: /^Greenhouse 2 system health/ }).hover();
  // The pencil sits beside the name, not across the card.
  const nameBox = (await renamed.locator('.px-system-tile-name').boundingBox())!, pencil = (await renamed.getByRole('button', { name: 'Rename Greenhouse 2' }).boundingBox())!;
  expect(pencil.x - (nameBox.x + nameBox.width)).toBeLessThan(16);
  if (output) await page.screenshot({ path: output + '-desktop.png' });
  await page.setViewportSize({ width: 390, height: 760 });
  if (output) await page.screenshot({ path: output + '-phone.png' });
  {
    // On a phone the name keeps to its own line and nothing spills out of the card.
    expect((await renamed.getByRole('link', { name: /^Greenhouse 2 system health/ }).locator('.px-system-tile-name').boundingBox())!.height).toBeLessThan(30);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1100, height: 760 });
  await renamed.getByRole('button', { name: 'Rename Greenhouse 2' }).click();
  if (output) await page.screenshot({ path: output + '-renaming.png' });
});

test('a change that is refused goes back and says so', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await open(page, { refuse: true });
  const card = page.getByRole('group', { name: '4 Pot Testbed', exact: true });
  await card.getByRole('button', { name: 'Rename 4 Pot Testbed' }).click();
  await page.getByLabel('Machine name').fill('Greenhouse 2');
  await page.getByLabel('Machine name').press('Enter');
  await expect(card.getByRole('alert')).toHaveText('Not saved');
  await expect(card.getByRole('link', { name: /^4 Pot Testbed system health/ })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Greenhouse 2', exact: true })).toHaveCount(0);
});

test('a backend that holds no colour yet shows the cards as before', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await open(page, { colours: false });
  const card = page.getByRole('group', { name: '4 Pot Testbed', exact: true });
  await expect(card).toBeVisible();
  await expect(page.locator('.px-machine-bar')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Rename/ })).toHaveCount(0);
  await expect(page.locator('input[type=color]')).toHaveCount(0);
});
