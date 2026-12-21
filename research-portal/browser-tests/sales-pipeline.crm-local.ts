// The sales pipeline in a real browser against the isolated local backend: real sign-in tokens,
// real row-level security and real saves. Synthetic accounts and leads only. Run with
// playwright.crm-local.config.ts (see that file); the ordinary browser tests do not pick this up.
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const accountsFile = process.env.EXACTH2O_CRM_LOCAL_ACCOUNTS;
const shots = resolve(here, '../test-results/crm-local/screenshots');
const project = '22222222-2222-4222-8222-222222222222';
type Who = 'EJ' | 'BERKLEY' | 'UNLISTED_ADMIN' | 'RESEARCHER' | 'VIEWER' | 'OTHER';
let env: Record<string, string> = {};
const sessions = new Map<Who, { access_token: string }>();

test.describe.configure({ mode: 'serial' });
test.skip(!accountsFile, 'Set EXACTH2O_CRM_LOCAL_ACCOUNTS to the accounts.env that scripts/crm-local/start.sh wrote.');

test.beforeAll(() => {
  env = Object.fromEntries(readFileSync(accountsFile!, 'utf8').split('\n').filter(line => line.includes('='))
    .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^'|'$/g, '')]));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(env.API_URL) || !/@127\.0\.0\.1:\d+\//.test(env.DB_URL)) throw new Error('These tests only run against the local stack.');
  // Start every run from the same synthetic leads.
  reseed();
  mkdirSync(shots, { recursive: true });
});

/** The local API's row cap: no answer carries more rows than this, whatever was asked. Null puts the default back. */
function rowCap(cap: number | null) {
  sql(cap ? `alter role authenticator set pgrst.db_max_rows = '${cap}'` : 'alter role authenticator reset pgrst.db_max_rows');
  sql(`notify pgrst, 'reload config'`);
}
test.afterAll(() => { if (accountsFile && env.DB_URL) rowCap(null); });

async function session(who: Who) {
  if (!sessions.has(who)) {
    const response = await fetch(`${env.API_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: env.ANON_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ email: env[`${who}_EMAIL`], password: env[`${who}_PASSWORD`] }) });
    const body = await response.json();
    if (!body.access_token) throw new Error(`Local sign-in failed for ${who}: ${response.status}`);
    sessions.set(who, body);
  }
  return sessions.get(who)!;
}

/** A browser signed in as one local test account. Anything that leaves this machine, other than the portal's web font, fails the test. */
async function signedIn(browser: Browser, who: Who | null, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  if (who) await context.addInitScript(value => localStorage.setItem('sb-127-auth-token', value), JSON.stringify(await session(who)));
  const page = await context.newPage();
  const outside: string[] = [];
  const failures: string[] = [];
  page.on('request', request => {
    const host = new URL(request.url()).hostname;
    if (host !== '127.0.0.1' && !/^fonts\.(googleapis|gstatic)\.com$/.test(host) && !request.url().startsWith('data:') && !request.url().startsWith('blob:')) outside.push(request.url());
  });
  page.on('pageerror', error => failures.push(error.message));
  return { context, page, outside, failures };
}

const api = async (who: Who, path: string, body?: unknown) => {
  const response = await fetch(`${env.API_URL}/rest/v1/${path}`, { method: body ? 'POST' : 'GET',
    headers: { apikey: env.ANON_KEY, authorization: `Bearer ${(await session(who)).access_token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json().catch(() => null) };
};
const asOf = async (page: Page, day: string) => {
  await page.getByLabel('View as of').fill(day);
  await expect(page.getByText(`showing ${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`)).toBeVisible();
};
const openPipeline = async (page: Page, query = '') => {
  await page.goto(`/?view=support&crm=pipeline${query}`);
  await expect(page.getByRole('heading', { name: 'Sales pipeline', level: 1 })).toBeVisible();
  await expect(leads(page).or(page.getByRole('region', { name: 'Stage board' })).or(page.getByRole('region', { name: 'Directory' })).first()).toBeVisible();
};
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
// Leads that are due sit in their own section above the website requests; the rest follow in "Leads".
const leads = (page: Page) => page.locator('section[aria-label="Due now"], section[aria-label="Leads"]');
const dueNow = (page: Page) => page.getByRole('region', { name: 'Due now' });
const intakeQueue = (page: Page) => page.getByRole('region', { name: 'Website requests to assign' });
const sql = (statement: string) => execFileSync('psql', [env.DB_URL, '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement], { stdio: 'pipe' }).toString().trim();
const reseed = () => execFileSync('psql', [env.DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-f', resolve(here, '../../scripts/crm-local/seed.sql')], { stdio: 'pipe' });
const panel = (page: Page) => page.locator('dialog.crm-panel');
const editor = (page: Page) => page.locator('dialog.crm-editor');
const close = async (...contexts: BrowserContext[]) => { for (const context of contexts) await context.close(); };

test('the Sales pipeline tile sits above Quotes with live counts, and the existing queues are unchanged', async ({ browser }) => {
  const { context, page, outside, failures } = await signedIn(browser, 'EJ');
  // Home → Admin → Sales & support → Sales pipeline.
  await page.goto('/');
  await page.getByRole('button', { name: 'Admin', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open sales and support' })).toBeVisible();
  await expect(page.getByText('Website analytics').first()).toBeVisible();
  await page.screenshot({ path: `${shots}/00-admin-1440.png`, fullPage: true });
  await page.getByRole('button', { name: 'Open sales and support' }).click();

  const support = page.getByRole('region', { name: 'Sales and support' });
  const tile = support.getByRole('button', { name: 'Open sales pipeline' });
  await expect(tile).toContainText('Open leads');
  await expect(tile.locator('.px-admin-stats > span').nth(0)).toHaveText('2Open leads');
  await expect(tile.locator('.px-admin-stats > span').nth(2)).toHaveText('2Quotes sent');
  await expect(support.getByRole('heading', { name: 'Quotes · 3' })).toBeVisible();
  await expect(support.getByRole('heading', { name: 'Emails · 1' })).toBeVisible();
  await expect(support.getByRole('button', { name: 'Delete quote request from A. Lee' })).toBeVisible();
  // All three staff tools precede the existing quote queue.
  const order = await support.evaluate(node => [...node.querySelectorAll('h1, .px-admin-tile, h2')].map(item => (item.querySelector('.px-admin-tile-head strong') ?? item).textContent?.trim()));
  expect(order.slice(0, 5)).toEqual(['Sales & support', 'Sales pipeline', 'Prospects', 'Grant proposals', 'Quotes · 3']);
  await page.screenshot({ path: `${shots}/01-sales-support-1440.png`, fullPage: true });

  await tile.click();
  await expect(page).toHaveURL(/view=support&crm=pipeline$/);
  await expect(page.getByRole('heading', { name: 'Sales pipeline', level: 1 })).toBeVisible();
  await asOf(page, '2026-12-19');
  const status = page.getByRole('status').filter({ hasText: 'open leads' });
  await expect(status).toHaveText('2 open leads · 0 due now · 2 quotes sent · 1 grant pending · 2 website requests');
  const rows = leads(page).locator('tbody tr');
  await expect(rows).toHaveCount(2);
  for (const text of ['Penn State', 'Quote sent', 'Follow up on the quote', 'Berkley', 'Jan 6, 2027']) await expect(rows.nth(0)).toContainText(text);
  for (const text of ['UMass Amherst', 'Quote sent', 'Grant pending', 'Check on the grant application', 'Berkley', 'Jan 15, 2027']) await expect(rows.nth(1)).toContainText(text);
  await expect(page.getByRole('region', { name: 'Website requests to assign' }).locator('tbody tr')).toHaveCount(2);
  // Reports: a missing estimate is left out and said so.
  await page.getByText('Reports', { exact: true }).click();
  await expect(page.locator('.crm-reports')).toContainText('$18,500 · 1 of 2 leads estimated');
  await expect(page.locator('.crm-reports')).toContainText('Customers with a won deal0');
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${shots}/02-pipeline-dec-19-1440.png`, fullPage: true });

  // Back returns to Sales & support, Forward to the pipeline; a refresh stays on the pipeline.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Sales & support', level: 1 })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Sales pipeline', level: 1 })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sales pipeline', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Sales & support' }).click();
  await expect(page.getByRole('heading', { name: 'Sales & support', level: 1 })).toBeVisible();
  expect(outside).toEqual([]);
  expect(failures).toEqual([]);
  await close(context);
});

test('Penn State on Jan 6, 2027: due, outcome required, reassigned to EJ with a new date, history keeps Berkley', async ({ browser }) => {
  const { context, page, failures } = await signedIn(browser, 'BERKLEY');
  await openPipeline(page);
  await asOf(page, '2027-01-06');
  await expect(page.getByRole('status').filter({ hasText: 'open leads' })).toHaveText('2 open leads · 1 due now · 2 quotes sent · 1 grant pending · 2 website requests');
  // The count is the filter.
  await page.getByRole('button', { name: '1 due now' }).click();
  await expect(leads(page).locator('tbody tr')).toHaveCount(1);
  await expect(leads(page).locator('tbody tr')).toContainText('Penn State');
  await expect(leads(page).locator('tbody tr')).toContainText('Today');
  await page.getByRole('button', { name: '2 open leads' }).click();
  await expect(leads(page).locator('tbody tr')).toHaveCount(2);
  await page.screenshot({ path: `${shots}/03-pipeline-jan-6-1440.png`, fullPage: true });

  const opener = leads(page).getByRole('button', { name: 'Penn State' });
  await opener.click();
  // The address names the lead by id only.
  await expect(page).toHaveURL(/crm=pipeline&lead=[0-9a-f-]{36}$/);
  expect(decodeURIComponent(page.url())).not.toMatch(/penn|morgan|quote|@/i);
  await expect(panel(page).getByRole('region', { name: 'Next action' })).toContainText('Follow up on the quoteDue today · Jan 6, 2027 · Berkley');
  await expect(panel(page).getByRole('region', { name: 'Related quote requests' })).toContainText('Greenhouse irrigation system');
  await expect(panel(page).getByRole('region', { name: 'Activity' }).locator('li')).toHaveCount(2);
  await page.screenshot({ path: `${shots}/04-penn-state-lead-1440.png` });

  await panel(page).getByRole('button', { name: 'Log follow-up' }).click();
  const form = editor(page);
  await expect(form.getByRole('heading', { name: 'Log follow-up' })).toBeVisible();
  await form.getByLabel('Next action').fill('Send the revised quote');
  await form.getByLabel('Owner').selectOption({ label: 'EJ' });
  await form.getByLabel('Due date').fill('2027-01-20');
  // No outcome: refused, and everything typed is still there.
  await form.getByRole('button', { name: 'Save follow-up' }).click();
  await expect(form.getByRole('alert')).toHaveText('Record the outcome of the follow-up.');
  await expect(form.getByLabel('Next action')).toHaveValue('Send the revised quote');
  await form.getByLabel('Outcome').fill('Spoke with Dr. Morgan. They want a revised quote for 64 pots.');
  await page.screenshot({ path: `${shots}/05-penn-state-follow-up-1440.png` });
  await form.getByRole('button', { name: 'Retry' }).click();
  await expect(form).toBeHidden();

  await expect(panel(page).getByRole('region', { name: 'Next action' })).toContainText('Send the revised quoteDue Jan 20, 2027 · EJ');
  const activity = panel(page).getByRole('region', { name: 'Activity' }).locator('li');
  await expect(activity).toHaveCount(3);
  for (const text of ['Follow-up', 'Berkley', 'Spoke with Dr. Morgan. They want a revised quote for 64 pots.', 'Completed: Follow up on the quote', 'Owner: Berkley → EJ', 'Next: Send the revised quote · Jan 20, 2027 · EJ'])
    await expect(activity.nth(0)).toContainText(text);
  await expect(activity.nth(1)).toContainText('Stage: Quote requested → Quote sent');
  await expect(activity.nth(2)).toContainText('Owner: Berkley');
  await page.screenshot({ path: `${shots}/06-penn-state-after-follow-up-1440.png` });

  // A refresh restores the same lead from the address, read back from the database.
  await page.reload();
  await expect(panel(page).getByRole('region', { name: 'Next action' })).toContainText('Send the revised quote');
  await expect(panel(page).getByRole('region', { name: 'Activity' }).locator('li')).toHaveCount(3);
  // Escape closes the lead and focus goes back to the page.
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL(/crm=pipeline$/);
  await asOf(page, '2027-01-06');
  await expect(page.getByRole('status').filter({ hasText: 'open leads' })).toHaveText('2 open leads · 0 due now · 2 quotes sent · 1 grant pending · 2 website requests');
  const row = leads(page).locator('tbody tr').filter({ hasText: 'Penn State' });
  for (const text of ['Send the revised quote', 'EJ', 'Jan 20, 2027']) await expect(row).toContainText(text);

  // A second person, in their own session, sees the same thing.
  const second = await signedIn(browser, 'EJ');
  await openPipeline(second.page);
  await second.page.getByLabel('Owner').selectOption({ label: 'EJ' });
  await expect(leads(second.page).locator('tbody tr')).toHaveCount(1);
  await expect(leads(second.page).locator('tbody tr')).toContainText('Send the revised quote');
  expect(failures).toEqual([]);
  await close(context, second.context);
});

test('UMass Amherst on Jan 15, 2027: the grant check-in is due; funding changes and the stage does not', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'BERKLEY');
  await openPipeline(page);
  await asOf(page, '2027-01-15');
  const row = leads(page).locator('tbody tr').filter({ hasText: 'UMass Amherst' });
  await expect(row).toContainText('Today');
  await expect(row).toContainText('Grant pending');
  await page.screenshot({ path: `${shots}/07-pipeline-jan-15-1440.png`, fullPage: true });
  await row.getByRole('button', { name: 'UMass Amherst' }).click();
  await expect(panel(page).getByRole('region', { name: 'Next action' })).toContainText('Check on the grant applicationDue today · Jan 15, 2027 · Berkley');
  await panel(page).getByRole('button', { name: 'Log follow-up' }).click();
  const form = editor(page);
  await form.getByLabel('Outcome').fill('Award letter expected in March.');
  await form.getByLabel('Funding').selectOption({ label: 'Grant awarded' });
  await form.getByLabel('Next action').fill('Confirm the purchase order');
  await form.getByLabel('Due date').fill('2027-03-15');
  await form.getByRole('button', { name: 'Save follow-up' }).click();
  await expect(form).toBeHidden();
  await expect(panel(page).getByRole('region', { name: 'Next action' })).toContainText('Confirm the purchase orderDue Mar 15, 2027 · Berkley');
  await expect(panel(page).locator('.crm-facts')).toContainText('StageQuote sent');
  await expect(panel(page).locator('.crm-facts')).toContainText('FundingGrant awarded');
  await expect(panel(page).getByRole('region', { name: 'Activity' }).locator('li').first()).toContainText('Funding: Grant pending → Grant awarded');
  await page.screenshot({ path: `${shots}/08-umass-after-check-in-1440.png` });
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'open leads' })).toHaveText('2 open leads · 0 due now · 2 quotes sent · 0 grants pending · 2 website requests');
  await close(context);
});

test('a save whose answer is lost keeps the draft, and the retry is recorded once', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'EJ');
  await openPipeline(page);
  await leads(page).getByRole('button', { name: 'Penn State' }).click();
  await panel(page).getByRole('button', { name: 'Add note' }).click();
  const form = editor(page);
  await form.getByLabel('Note').fill('Prefers email over phone.');
  // First: the request never leaves the browser. Then: the database saves it but the answer is dropped.
  let attempt = 0;
  await page.route('**/rest/v1/rpc/crm_write_lead', async route => {
    attempt += 1;
    if (attempt === 1) return route.abort('connectionfailed');
    if (attempt === 2) { await route.fetch(); return route.abort('connectionreset'); }
    return route.continue();
  });
  await form.getByRole('button', { name: 'Save note' }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(form.getByLabel('Note')).toHaveValue('Prefers email over phone.');
  expect((await api('EJ', 'crm_activities?select=id&kind=eq.note')).body).toHaveLength(0);
  await form.getByRole('button', { name: 'Retry' }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(form.getByLabel('Note')).toHaveValue('Prefers email over phone.');
  await page.screenshot({ path: `${shots}/09-failed-save-keeps-draft-1440.png` });
  await form.getByRole('button', { name: 'Retry' }).click();
  await expect(form).toBeHidden();
  expect(attempt).toBe(3);
  await expect(panel(page).getByRole('region', { name: 'Activity' }).locator('li').filter({ hasText: 'Prefers email over phone.' })).toHaveCount(1);
  expect((await api('EJ', 'crm_activities?select=id&kind=eq.note')).body).toHaveLength(1);
  await close(context);
});

test('two people edit the same lead: the second save is refused, the draft kept, and it saves after loading the latest', async ({ browser }) => {
  const first = await signedIn(browser, 'BERKLEY');
  const second = await signedIn(browser, 'EJ');
  for (const { page } of [first, second]) {
    await openPipeline(page);
    await leads(page).getByRole('button', { name: 'UMass Amherst' }).click();
    await panel(page).getByRole('button', { name: 'Edit' }).click();
    await expect(editor(page).getByLabel('Organization')).toHaveValue('UMass Amherst');
  }
  await second.page.locator('dialog.crm-editor').getByLabel('Funding note').fill('NSF award, decision in March');
  await second.page.locator('dialog.crm-editor').getByRole('button', { name: 'Save changes' }).click();
  await expect(editor(second.page)).toBeHidden();

  const form = editor(first.page);
  await form.getByLabel('Hardware estimate (USD, one-time)').fill('9200');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(form.getByRole('alert')).toContainText('A teammate changed this lead after you opened it. Your draft is kept');
  await expect(form.getByLabel('Hardware estimate (USD, one-time)')).toHaveValue('9200');
  await first.page.screenshot({ path: `${shots}/10-teammate-saved-first-1440.png` });
  await form.getByRole('button', { name: 'Load latest details' }).click();
  await expect(form.getByRole('alert')).toContainText('Latest details loaded');
  await form.getByRole('button', { name: 'Retry' }).click();
  await expect(form).toBeHidden();
  await expect(panel(first.page).locator('.crm-facts')).toContainText('$9,200');
  const saved = (await api('EJ', 'crm_leads?select=funding_note,hardware_estimate,version&organization_name=eq.UMass%20Amherst')).body[0];
  // Both changes are kept: the retried edit sends only the field this person changed.
  expect(Number(saved.hardware_estimate)).toBe(9200);
  expect(saved.funding_note).toBe('NSF award, decision in March');
  await expect(panel(first.page).locator('.crm-facts')).toContainText('NSF award, decision in March');
  await close(first.context, second.context);
});

test('won leaves no reminder; reopening needs a new next step', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'EJ');
  await openPipeline(page);
  await leads(page).getByRole('button', { name: 'Penn State' }).click();
  await panel(page).getByRole('button', { name: 'Log follow-up' }).click();
  let form = editor(page);
  await form.getByLabel('Outcome').fill('Purchase order received.');
  await form.getByLabel('Mark won').check();
  await expect(form.getByLabel('Next action')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save follow-up' }).click();
  await expect(form).toBeHidden();
  await expect(panel(page).getByRole('region', { name: 'Outcome' })).toContainText('Won');
  await expect(panel(page).getByRole('region', { name: 'Outcome' })).toContainText('Purchase order received.');
  expect((await api('EJ', 'crm_tasks?select=id&status=eq.open&title=eq.Send%20the%20revised%20quote')).body).toHaveLength(0);
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'open lead' })).toContainText('1 open lead · 0 due now · 1 quote sent');
  await expect(leads(page).locator('tbody tr')).toHaveCount(1);
  await page.getByText('Reports', { exact: true }).click();
  await expect(page.locator('.crm-reports')).toContainText('Customers with a won deal1');

  // Closed leads are a filter away.
  await page.locator('.crm-filter > summary').click();
  await page.locator('.crm-filter').getByLabel('Show').selectOption({ label: 'Closed' });
  await expect(leads(page).getByRole('heading')).toContainText('Closed · 1');
  await expect(leads(page).locator('tbody tr')).toContainText('Purchase order received.');
  await page.screenshot({ path: `${shots}/11-closed-leads-1440.png`, fullPage: true });
  await leads(page).getByRole('button', { name: 'Penn State' }).click();
  await panel(page).getByRole('button', { name: 'Reopen' }).click();
  form = editor(page);
  await form.getByRole('button', { name: 'Reopen lead' }).click();
  await expect(form.getByRole('alert')).toHaveText('An open lead needs a next action and a due date.');
  await form.getByLabel('Next action').fill('Scope the second greenhouse');
  await form.getByLabel('Due date').fill('2027-02-01');
  await form.getByLabel('Why it is reopening').fill('Second greenhouse approved.');
  await form.getByRole('button', { name: 'Retry' }).click();
  await expect(form).toBeHidden();
  await expect(panel(page).getByRole('region', { name: 'Next action' })).toContainText('Scope the second greenhouse');
  await expect(panel(page).getByRole('region', { name: 'Activity' }).locator('li').first()).toContainText('Reopened');
  await close(context);
});

test('a website request becomes one lead, leaves the queue, and stays under Quotes', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'BERKLEY');
  await openPipeline(page);
  const queue = page.getByRole('region', { name: 'Website requests to assign' });
  await expect(queue.locator('tbody tr')).toHaveCount(2);
  await queue.getByRole('button', { name: 'Assign the request from A. Lee' }).click();
  const form = editor(page);
  await expect(form.getByLabel('Organization')).toHaveValue('Sample University');
  await expect(form.getByLabel('Contact name')).toHaveValue('A. Lee');
  await expect(form.getByLabel('Lead source')).toHaveValue('website_quote');
  await form.getByLabel('Next action').fill('Prepare the quote');
  await form.getByLabel('Due date').fill('2026-12-22');
  await form.getByRole('button', { name: 'Save lead' }).click();
  await expect(form).toBeHidden();
  // The new lead opens, already tied to the request it came from.
  await expect(panel(page).getByRole('heading', { name: 'Sample University' })).toBeVisible();
  await expect(panel(page).getByRole('region', { name: 'Related quote requests' })).toContainText('Greenhouse study');
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(queue.locator('tbody tr')).toHaveCount(1);
  expect((await api('BERKLEY', 'crm_opportunities?select=id&title=eq.Greenhouse%20study')).body).toHaveLength(1);

  // The other request is linked to a lead that already exists.
  await queue.getByRole('button', { name: 'Link the request from J. Taylor to a lead' }).click();
  const link = editor(page);
  await link.getByLabel('Find an open lead').fill('UMass');
  await link.getByLabel(/UMass Amherst/).check();
  await link.getByRole('button', { name: 'Link request' }).click();
  await expect(panel(page).getByRole('region', { name: 'Related quote requests' })).toContainText('Field trial');
  await panel(page).getByRole('button', { name: 'Close' }).click();
  await expect(queue).toHaveCount(0);

  // Sales & support still lists all three requests; deleting one there leaves the lead and its history.
  await page.getByRole('button', { name: 'Sales & support' }).click();
  const support = page.getByRole('region', { name: 'Sales and support' });
  await expect(support.getByRole('heading', { name: 'Quotes · 3' })).toBeVisible();
  await expect(support.getByRole('button', { name: 'Open sales pipeline' }).locator('.px-admin-stats > span').first()).toHaveText('3Open leads');
  page.once('dialog', dialog => void dialog.accept());
  await support.getByRole('button', { name: 'Delete quote request from J. Taylor' }).click();
  await expect(support.getByRole('heading', { name: 'Quotes · 2' })).toBeVisible();
  await openPipeline(page);
  await leads(page).getByRole('button', { name: 'UMass Amherst' }).click();
  await expect(panel(page).getByRole('region', { name: 'Related quote requests' })).toContainText('None linked.');
  await expect(panel(page).getByRole('region', { name: 'Activity' })).toContainText('The linked website request was deleted.');
  await expect(panel(page).getByRole('region', { name: 'Activity' })).toContainText('Award letter expected in March.');
  await close(context);
});

test('board and directory show the same records; a stage changes from the keyboard', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'EJ');
  await openPipeline(page);
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(page).toHaveURL(/crm=board$/);
  const board = page.getByRole('region', { name: 'Stage board' });
  await expect(board.getByRole('region', { name: /^Quote sent, 1 lead$/ })).toContainText('UMass Amherst');
  const stage = board.getByLabel('Stage for UMass Amherst');
  await stage.focus();
  await stage.selectOption({ label: 'Written into grant' });
  await expect(board.getByRole('region', { name: /^Written into grant, 1 lead$/ })).toContainText('UMass Amherst');
  await page.screenshot({ path: `${shots}/12-board-1440.png`, fullPage: true });
  // Won… and Lost… ask for the outcome instead of moving silently.
  await board.getByLabel('Stage for UMass Amherst').selectOption({ label: 'Lost…' });
  await expect(editor(page).getByRole('heading', { name: 'Log follow-up' })).toBeVisible();
  await expect(editor(page).getByLabel('Mark lost')).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeHidden();
  await expect(board.getByRole('region', { name: /^Written into grant, 1 lead$/ })).toContainText('UMass Amherst');

  await page.getByRole('button', { name: 'Directory', exact: true }).click();
  const directory = page.getByRole('region', { name: 'Directory' });
  await expect(directory.locator('tbody tr')).toHaveCount(3);
  const umass = directory.locator('tbody tr').filter({ hasText: 'UMass Amherst' });
  for (const text of ['Plant Stress Physiology Lab', 'Dr. Jamie Rivera', 'Grant-funded drought study system', 'Written into grant']) await expect(umass).toContainText(text);
  await page.screenshot({ path: `${shots}/13-directory-1440.png`, fullPage: true });
  await umass.getByRole('button', { name: 'Grant-funded drought study system' }).click();
  await expect(panel(page).locator('.crm-facts')).toContainText('StageWritten into grant');
  await page.keyboard.press('Escape');
  // Refresh and Back keep the chosen view.
  await page.reload();
  await expect(page.getByRole('region', { name: 'Directory' })).toBeVisible();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(leads(page).locator('tbody tr').filter({ hasText: 'UMass Amherst' })).toContainText('Written into grant');
  await close(context);
});

test('CSV: export is spreadsheet-safe and import validates, previews and flags duplicates', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'EJ');
  await openPipeline(page);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^exacth2o-sales-pipeline-\d{4}-\d{2}-\d{2}\.csv$/);
  const exported = readFileSync(await file.path(), 'utf8');
  expect(exported.split('\r\n')[0]).toContain('Organization,Lab,Contact,Email');
  for (const text of ['Penn State', 'UMass Amherst', 'Sample University', 'Written into grant']) expect(exported).toContain(text);

  await page.getByRole('button', { name: 'Import CSV' }).click();
  const form = page.locator('dialog.crm-import');
  await form.getByLabel('CSV file').setInputFiles({ name: 'leads.csv', mimeType: 'text/csv', buffer: Buffer.from([
    'Institution,Lab,Contact,Email,Opportunity,Stage,Funding,Owner,Next step,Due date,Hardware',
    'Example Institute,Soil Lab,J. Taylor,taylor@example.invalid,Field trial system,Qualified,Budget approved,Berkley,Send overview,1/20/2027,"$12,500"',
    '=HYPERLINK("http://example.invalid") College,,K. Morgan,morgan@example.invalid,Calibration study,,,,,,',
    'Penn State,Controlled Environment Lab,Dr. Alex Morgan,alex.morgan@pennstate.example.invalid,Greenhouse irrigation system,,,,,,',
    'Broken University,,,not-an-email,,Negotiating,,Nobody,,13/45/2027,lots',
  ].join('\n')) });
  await expect(form.getByRole('status')).toContainText('2 leads will be added, with 2 new organizations. 1 row needs a fix and will be left out. 1 row looks like a duplicate: tick it to import anyway.');
  await expect(form.getByLabel('Organization (required)')).toHaveValue('0');
  const preview = form.locator('.crm-preview-table tbody tr');
  await expect(preview.nth(2)).toContainText('Matches an existing lead');
  await expect(preview.nth(3)).toContainText('The email address is not valid');
  await expect(form.getByLabel('Import row 5')).toBeDisabled();
  await page.screenshot({ path: `${shots}/14-csv-import-preview-1440.png` });
  await form.getByRole('button', { name: 'Import 2 leads' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('Imported 2 leads, adding 2 organizations. 2 rows were left out.')).toBeVisible();
  const imported = (await api('EJ', 'crm_leads?select=organization_name,stage,funding_status,next_action,due_on,hardware_estimate,source&source=eq.import&order=organization_name')).body;
  expect(imported).toHaveLength(2);
  expect(imported[1]).toMatchObject({ organization_name: 'Example Institute', stage: 'qualified', funding_status: 'budget_approved', next_action: 'Send overview', due_on: '2027-01-20' });
  // The formula-looking name is stored as typed and neutralised on the way out.
  const again = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect(readFileSync(await (await again).path(), 'utf8')).toContain(`"'=HYPERLINK(""http://example.invalid"") College"`);
  await close(context);
});

test('phones: stacked rows, no sideways scroll at 390px or 320px, a full-screen lead with a way back, Escape and focus', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'EJ', { width: 390, height: 844 });
  await page.goto('/?view=support');
  await expect(page.getByRole('button', { name: 'Open sales pipeline' })).toContainText('Quotes sent');
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${shots}/15-sales-support-390.png`, fullPage: true });
  await page.getByRole('button', { name: 'Open sales pipeline' }).click();
  await expect(leads(page).locator('tbody tr').first()).toBeVisible();
  await noSidewaysScroll(page);
  // Each lead is a stack, not a table row.
  await expect(leads(page).locator('tbody tr').first()).toHaveCSS('display', 'grid');
  await page.screenshot({ path: `${shots}/16-pipeline-390.png`, fullPage: true });

  const opener = leads(page).getByRole('button', { name: 'UMass Amherst' });
  await opener.click();
  const box = await panel(page).boundingBox();
  expect(box?.width).toBe(390);
  await expect(panel(page).getByRole('button', { name: 'Sales pipeline' })).toBeVisible();
  await page.screenshot({ path: `${shots}/17-lead-390.png` });
  await panel(page).getByRole('button', { name: 'Log follow-up' }).click();
  expect((await editor(page).boundingBox())!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: `${shots}/18-follow-up-390.png` });
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeHidden();
  await expect(panel(page).getByRole('button', { name: 'Log follow-up' })).toBeFocused();
  await panel(page).getByRole('button', { name: 'Sales pipeline' }).click();
  await expect(panel(page)).toBeHidden();
  await expect(opener).toBeFocused();

  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stage board' })).toBeVisible();
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${shots}/19-board-390.png`, fullPage: true });
  await page.getByRole('button', { name: 'List', exact: true }).click();

  await page.setViewportSize({ width: 320, height: 640 });
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${shots}/20-pipeline-320.png`, fullPage: true });
  await page.getByRole('button', { name: 'New lead' }).click();
  expect((await editor(page).boundingBox())!.width).toBeLessThanOrEqual(320);
  await expect(editor(page).getByLabel('Organization')).toBeVisible();
  await page.screenshot({ path: `${shots}/21-new-lead-320.png` });
  await page.keyboard.press('Escape');
  await leads(page).getByRole('button', { name: 'UMass Amherst' }).click();
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${shots}/22-lead-320.png` });
  await close(context);
});

test('due follow-ups come before website requests, and a queue of more than 25 requests pages without skips or repeats', async ({ browser }) => {
  reseed();
  // 30 more synthetic website requests through the ordinary insert path (the capture trigger queues them).
  // Numbers 1 to 3 arrive in the same instant, so only the id can order them.
  sql(`insert into public.quote_requests (id, project_id, created_at, updated_at, name, email, organization, application, message, status, notification_status)
    select ('c3000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${project}',
      case when n <= 3 then timestamptz '2026-12-10 09:00:00-05' else timestamptz '2026-12-10 09:00:00-05' + make_interval(mins => n) end,
      now(), 'Queue Person ' || lpad(n::text, 2, '0'), 'queue' || n || '@example.invalid', 'Queue Lab ' || lpad(n::text, 2, '0'),
      'Synthetic request ' || lpad(n::text, 2, '0'), 'Synthetic queue entry', 'new', 'sent'
    from generate_series(1, 30) n`);
  // Newest first: the two seeded requests (Dec 18, Dec 17), then 30 down to 4, then 1, 2, 3 by id.
  const expected = ['A. Lee', 'J. Taylor', ...Array.from({ length: 27 }, (_, index) => `Queue Person ${String(30 - index).padStart(2, '0')}`), 'Queue Person 01', 'Queue Person 02', 'Queue Person 03'];
  // The server answers with at most 7 rows for the whole of this test, fewer than any page the screen
  // asks for. Every count and order below has to be reached through several bounded reads.
  rowCap(7);
  await expect.poll(async () => (await api('BERKLEY', 'crm_quote_intake?select=quote_request_id&limit=50')).body?.length).toBe(7);
  const { context, page, failures } = await signedIn(browser, 'BERKLEY', { width: 390, height: 844 });
  const names = () => intakeQueue(page).locator('tbody tr td:nth-child(2)').evaluateAll(cells => cells.map(cell => cell.firstChild?.textContent ?? ''));
  await openPipeline(page);
  await asOf(page, '2027-01-06');

  // On a phone the follow-up that is due is the first thing under the toolbar, above 32 waiting requests.
  await expect(page.getByRole('status').filter({ hasText: 'open leads' })).toHaveText('2 open leads · 1 due now · 2 quotes sent · 1 grant pending · 32 website requests');
  await expect(dueNow(page).getByRole('heading')).toHaveText('Due now · 1 · most overdue first');
  await expect(dueNow(page).locator('tbody tr')).toHaveCount(1);
  await expect(dueNow(page).locator('tbody tr')).toContainText('Penn State');
  await expect(dueNow(page).locator('tbody tr')).toContainText('Today');
  await expect(intakeQueue(page).getByRole('heading')).toHaveText('Website requests to assign · 32 · newest first');
  await expect(page.getByRole('region', { name: 'Leads' }).getByRole('heading')).toHaveText('Upcoming · 1 · next due first');
  const sections = await page.locator('.crm-page > section').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
  expect(sections).toEqual(['Due now', 'Website requests to assign', 'Leads']);
  const dueBox = (await dueNow(page).getByRole('button', { name: 'Penn State' }).boundingBox())!;
  expect(dueBox.y + dueBox.height).toBeLessThan(844);
  expect(dueBox.y).toBeLessThan((await intakeQueue(page).boundingBox())!.y);
  await noSidewaysScroll(page);
  await page.screenshot({ path: `${shots}/24-due-before-requests-390.png` });
  await page.screenshot({ path: `${shots}/25-due-before-requests-390-full.png`, fullPage: true });

  // The count in the header goes to the queue.
  await page.getByRole('button', { name: '32 website requests to assign. Go to the queue.' }).click();
  await expect(intakeQueue(page).getByRole('heading')).toBeFocused();
  await expect(intakeQueue(page).getByRole('heading')).toBeInViewport();

  // A short first page, then the rest, in one stable order.
  expect(await names()).toEqual(expected.slice(0, 10));
  await expect(intakeQueue(page).locator('.crm-more')).toContainText('Showing 10 of 32.');
  // A teammate handles three of the newest while this page is open.
  for (const n of [30, 29, 28]) expect((await api('EJ', 'rpc/crm_resolve_intake', { p_project_id: project, p_request_id: crypto.randomUUID(),
    p_quote_request_id: `c3000000-0000-4000-8000-${String(n).padStart(12, '0')}`, p_action: 'dismiss', p_opportunity_id: null })).status).toBeLessThan(300);
  const afterTeammate = expected.filter(name => !['Queue Person 30', 'Queue Person 29', 'Queue Person 28'].includes(name));
  await intakeQueue(page).getByRole('button', { name: 'Show more requests' }).click();
  await expect(intakeQueue(page).locator('tbody tr')).toHaveCount(29);
  expect(await names()).toEqual(afterTeammate);
  await expect(intakeQueue(page).getByRole('heading')).toHaveText('Website requests to assign · 29 · newest first');
  await expect(intakeQueue(page).locator('.crm-more')).toHaveCount(0);

  // Handle a newer request; an older one is still there to work on, and nothing is listed twice.
  await page.reload();
  await asOf(page, '2027-01-06');
  await expect(intakeQueue(page).locator('tbody tr')).toHaveCount(10);
  page.once('dialog', dialog => void dialog.accept());
  await intakeQueue(page).getByRole('button', { name: 'Set aside the request from A. Lee' }).click();
  await expect(intakeQueue(page).getByRole('heading')).toHaveText('Website requests to assign · 28 · newest first');
  const afterNewer = afterTeammate.filter(name => name !== 'A. Lee');
  await expect(intakeQueue(page).locator('tbody tr')).toHaveCount(10);
  expect(await names()).toEqual(afterNewer.slice(0, 10));
  await intakeQueue(page).getByRole('button', { name: 'Show more requests' }).click();
  await expect(intakeQueue(page).locator('tbody tr')).toHaveCount(28);
  const shown = await names();
  expect(shown).toEqual(afterNewer);
  expect(new Set(shown).size).toBe(28);
  await intakeQueue(page).getByRole('button', { name: 'Assign the request from Queue Person 03' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/26-oldest-request-390.png` });
  await intakeQueue(page).getByRole('button', { name: 'Assign the request from Queue Person 03' }).click();
  const form = editor(page);
  await expect(form.getByLabel('Organization')).toHaveValue('Queue Lab 03');
  await form.getByLabel('Next action').fill('Reply to the oldest request');
  await form.getByLabel('Due date').fill('2027-01-08');
  await form.getByRole('button', { name: 'Save lead' }).click();
  await expect(panel(page)).toContainText('Reply to the oldest request');
  await panel(page).getByRole('button', { name: 'Sales pipeline' }).click();
  await expect(intakeQueue(page).getByRole('heading')).toHaveText('Website requests to assign · 27 · newest first');
  await expect(page.getByRole('status').filter({ hasText: 'open leads' })).toContainText('27 website requests');
  expect(sql(`select count(*) from public.crm_quote_intake where project_id = '${project}' and status = 'unassigned'`)).toBe('27');
  // The follow-up that is due has not moved.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(dueNow(page).getByRole('button', { name: 'Penn State' })).toBeInViewport();

  // 320px: the same order, nothing off the side.
  await page.setViewportSize({ width: 320, height: 640 });
  await noSidewaysScroll(page);
  const narrow = (await dueNow(page).getByRole('button', { name: 'Penn State' }).boundingBox())!;
  // The section's heading is on the first screen. The row under it is too, once the development-only
  // "View as of" control (absent from the released build) is left out of the measure.
  await expect(dueNow(page).getByRole('heading')).toBeInViewport();
  const devOnly = (await page.locator('.crm-demo').evaluateAll(nodes => nodes.reduce((sum, node) => sum + node.getBoundingClientRect().height, 0)));
  expect(devOnly).toBeGreaterThan(0);
  expect(narrow.y + narrow.height - devOnly).toBeLessThan(640);
  expect(narrow.y).toBeLessThan((await intakeQueue(page).boundingBox())!.y);
  await page.screenshot({ path: `${shots}/27-due-before-requests-320.png` });

  // The board has no queue of its own; the count there returns to the list and the queue.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stage board' })).toBeVisible();
  await page.getByRole('button', { name: /website requests to assign\. Go to the queue\./ }).click();
  await expect(intakeQueue(page).getByRole('heading')).toBeFocused();
  await page.screenshot({ path: `${shots}/28-due-before-requests-1440.png`, fullPage: true });
  expect(failures).toEqual([]);
  await close(context);
  rowCap(null);
  await expect.poll(async () => (await api('BERKLEY', 'crm_quote_intake?select=quote_request_id&limit=50')).body?.length).toBeGreaterThan(7);
  reseed();
});

test('an unlisted admin, a researcher, a viewer, another project and a signed-out visitor get nothing', async ({ browser }) => {
  for (const who of ['UNLISTED_ADMIN', 'RESEARCHER', 'VIEWER', 'OTHER'] as const) {
    const { context, page } = await signedIn(browser, who);
    const asked: string[] = [];
    page.on('response', response => { if (/\/rest\/v1\/(rpc\/)?crm_/.test(response.url())) asked.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    await page.goto(`/?project=${project}&view=support&crm=pipeline`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Penn State')).toHaveCount(0);
    await expect(page.getByText('UMass Amherst')).toHaveCount(0);
    if (who !== 'OTHER') {
      await expect(page.getByRole('heading', { name: 'Sales pipeline' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Open sales pipeline' })).toHaveCount(0);
    }
    if (who === 'UNLISTED_ADMIN') await page.screenshot({ path: `${shots}/23-unlisted-admin-1440.png` });
    // Asking the database directly with this account's own token.
    for (const table of ['crm_leads', 'crm_opportunities', 'crm_tasks', 'crm_activities', 'crm_contacts', 'crm_organizations', 'crm_quote_intake'])
      expect((await api(who, `${table}?select=*&project_id=eq.${project}`)).body, `${who} reads ${table}`).toEqual([]);
    expect((await api(who, 'rpc/crm_pipeline_summary', { p_project_id: project })).status, `${who} summary`).toBe(403);
    expect((await api(who, 'rpc/crm_staff', { p_project_id: project })).status, `${who} staff`).toBe(403);
    expect((await api(who, 'rpc/crm_write_lead', { p_project_id: project, p_request_id: crypto.randomUUID(), p_action: 'create', p_lead: { organization: 'Denied University' } })).status, `${who} write`).toBe(403);
    expect((await api(who, 'rpc/crm_import_leads', { p_project_id: project, p_request_id: crypto.randomUUID(), p_rows: [{ organization: 'Denied import' }] })).status, `${who} import`).toBe(403);
    await close(context);
  }
  expect((await api('EJ', 'crm_organizations?select=id&name=like.Denied*')).body).toEqual([]);
  // The other project's own staff see their own pipeline, and only that.
  const own = (await api('OTHER', 'crm_leads?select=organization_name')).body;
  expect(own).toEqual([{ organization_name: 'Isolation Check University' }]);

  const { context, page } = await signedIn(browser, null);
  await page.goto('/?view=support&crm=pipeline');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Sales pipeline' })).toHaveCount(0);
  await expect(page.getByText('Penn State')).toHaveCount(0);
  const anonymous = await fetch(`${env.API_URL}/rest/v1/crm_leads?select=*`, { headers: { apikey: env.ANON_KEY } });
  expect(anonymous.status).toBeGreaterThanOrEqual(401);
  await close(context);
});
