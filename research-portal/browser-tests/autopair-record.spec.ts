import { expect, test, type Page } from '@playwright/test';

// A link to a finished Autopair run opens its record: the saved matches and traces, read only.
const rhee = { project: '22222222-2222-4222-8222-222222222222', device: '3100e37ee3205651fe3dd86dafd4dc0c' };
const RUN = '0d1c0de0-0000-4000-8000-00000000d1c1';
const user = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'field@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const now = new Date().toISOString();
const probes = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(address => 'D30GQN2D:' + address);
// Rhee's December 1 run as it was left: closed, pots 1–7 matched.
const record = { id: RUN, projectId: rhee.project, deviceId: rhee.device, system: 'Rhee', pulse: { seconds: 3, single: 10 }, readOnly: true, owner: false, canClose: false,
  closedAt: '2026-12-02T03:41:00Z', tracedPots: [1, 2, 3, 4, 5, 6, 7], updatedAt: '2026-12-02T03:41:00Z', workerVersion: 2, status: 'closed', phase: 'review', message: '', finished: 7,
  lastPot: 7, coverage: null, decisions: [], preview: [], issues: [], unconfirmed: [], missing: [],
  evidence: Object.fromEntries(probes.map((key, n) => [n + 1, { rises: [{ key, delta: n === 5 ? 9.09 : 4 + n, rawDelta: 30 + n }], reason: 'Clear rise' }])),
  matches: probes.map((sensorKey, n) => ({ pot: n + 1, name: `Calibration-Pot${n + 1}`, sensorKey, valveKey: `0x24:${n + 1}`, delta: n === 5 ? 9.09 : 4 + n })),
  setup: { name: 'Calibration Test', mode: 'calibration', curve: 'matts greenhouse pots', pots: probes.map((_, n) => ({ pot: n + 1, group: 'Calibration', target: null })) } };

async function open(page: Page, role: 'researcher' | 'viewer', found = true) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: user.id, role: 'authenticated', aud: 'authenticated', exp })).toString('base64url')}.test`;
  await page.addInitScript(({ token, user, exp }) => localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })), { token, user, exp });
  const config = { project_id: rhee.project, device_id: rhee.device, pairings: [], sensors: probes.map((key, i) => ({ id: i + 1, boardSerialId: 'D30GQN2D', address: key.split(':')[1] })),
    calibrations: [{ name: 'matts greenhouse pots', polynomialCoefficientsCommaDelimited: '100.68,-0.1289,0.00004' }], groups: [], observed_at: now, updated_at: now, config_hash: 'preview' };
  const machine = { projectId: rhee.project, deviceId: rhee.device, label: 'Rhee', calibration: true, reason: null, pulseSeconds: 3, singlePulseSeconds: 10, singleProbe: true, defaultCurve: 'matts greenhouse pots',
    map: Array.from({ length: 12 }, (_, n) => ({ pot: n + 1, output: n + 1, relayAddress: 36, channel: n + 1, status: 'verified' })) };
  const seen: { action: string; id?: string; pot?: number; projectId?: string; deviceId?: string }[] = [];
  await page.route('https://*.supabase.co/**', async route => {
    const req = route.request(), url = new URL(req.url()), endpoint = url.pathname.split('/').pop(); let data: unknown = [];
    switch (endpoint) {
      case 'user': data = user; break;
      case 'portal_access': data = [{ project_id: rhee.project, role, access_scope: 'project', email: user.email, created_at: now }]; break;
      case 'projects': data = [{ id: rhee.project, name: 'Rhee Lab' }]; break;
      case 'devices': data = [{ id: rhee.device }]; break;
      case 'device_config_state': data = url.searchParams.has('device_id') ? config : [config]; break;
      case 'rhee-discovery': {
        const body = req.postDataJSON(); seen.push({ action: body.action, id: body.id, pot: body.pot, projectId: body.projectId, deviceId: body.deviceId });
        if (body.action === 'machine') data = { machine };
        // No run is open: the December 1 run is closed.
        else if (body.action === 'status' || body.action === 'tick') data = { run: null };
        else if (body.action === 'record') data = { run: found && body.id === RUN ? record : null };
        else if (body.action === 'trace') data = { trace: null, coverage: null };
        // Sent by the New experiment form a researcher goes on to; the record's own reads are checked before that.
        else if (body.action === 'readiness') data = { readiness: { ready: true, reasons: [], darkAdapters: [], connected: true } };
        else throw Error('A saved record must not send ' + body.action);
        break; }
      case 'device_runtime_state': case 'latest_device_state': case 'commissioning_sessions': data = null; break;
      default: if (req.method() === 'POST' && /control-command|manual-hold|experiment-builder/.test(url.pathname)) throw Error('Unexpected controller write');
    }
    await route.fulfill({ json: data, headers: { 'content-range': '*/0' } });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/portal?view=new-experiment&discovery=${RUN}`);
  return seen;
}

for (const role of ['researcher', 'viewer'] as const) {
  test(`a saved Autopair link opens its seven matches read only for a ${role}`, async ({ page }) => {
    const seen = await open(page, role);
    const saved = page.getByRole('region', { name: 'Saved Autopair run' });
    await expect(saved.getByRole('heading', { name: 'Calibration Test' })).toBeVisible();
    await expect(saved.getByText('Closed · read only', { exact: true })).toBeVisible();
    await expect(saved.getByText(/matts greenhouse pots · 7 pots · 7 matched/)).toBeVisible();
    // All seven saved matches, pot 6 with its measured rise.
    await expect(saved.locator('.dt-matches button')).toHaveCount(7);
    await expect(saved.locator('.dt-matches button').nth(5)).toHaveText('Pot 6 · D30GQN2D:F · +9.09 VWC points');
    await saved.locator('.dt-matches button').nth(5).click();
    await expect(saved.getByRole('heading', { name: 'Pot 6', exact: true })).toBeVisible();
    await expect(saved.getByText('Matched · D30GQN2D:F', { exact: true })).toBeVisible();
    // Nothing on a record can start, pulse, stop, apply or close.
    await expect(saved.getByRole('button', { name: /Start|Stop|Retry|Pulse|Test pot|Save matches|Close setup|Return to saved setup|Continue to create|Live readings/i })).toHaveCount(0);
    await expect(page.getByText(/setup has closed|run unavailable/i)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('autopair-record.png'), fullPage: true });
    // Only reads were sent, each naming Rhee and the run.
    expect(new Set(seen.map(call => call.action))).toEqual(new Set(['machine', 'status', 'record', 'trace'].filter(action => seen.some(call => call.action === action))));
    expect(seen.filter(call => call.action === 'record').every(call => call.id === RUN && call.projectId === rhee.project)).toBe(true);
    expect(seen.some(call => call.action === 'trace' && call.id === RUN && call.pot === 6)).toBe(true);
    if (role === 'researcher') {
      // From the record, a researcher can go on to a new experiment; the record itself is untouched.
      await saved.getByRole('button', { name: 'New experiment', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'New experiment', exact: true })).toBeVisible();
      await expect(page).not.toHaveURL(/discovery=/);
    }
  });
}

test('a link to a run that is not on this system says so', async ({ page }) => {
  await open(page, 'viewer', false);
  await expect(page.getByText('Autopair run unavailable', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Saved Autopair run' })).toHaveCount(0);
});
