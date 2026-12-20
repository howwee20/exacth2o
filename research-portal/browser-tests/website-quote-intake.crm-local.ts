// The public quote form, end to end, on the isolated local stack: the real quote.html in a browser,
// the real submit-quote Edge Function, the real database functions, then a staff member assigning
// the request in the Sales pipeline. Synthetic people only. No email provider is configured, so no
// message can leave; every request to a host other than this machine is refused and recorded.
//
// Needs scripts/crm-local/start.sh and the function served beside it (see scripts/crm-local/README.md).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const site = resolve(here, '../..');
const accountsFile = process.env.EXACTH2O_CRM_LOCAL_ACCOUNTS;
const shots = resolve(here, '../test-results/crm-local/screenshots');
const project = '22222222-2222-4222-8222-222222222222';
const siteOrigin = 'http://127.0.0.1:8123';
const productionFunction = 'https://zmhdclcjrkntrpynozvo.functions.supabase.co/submit-quote';
let env: Record<string, string> = {};
let server: Server;
let localFunction = '';
/** Exactly what the browser sent for tester one, to send again as a second click would. */
let firstSubmission = '';

test.describe.configure({ mode: 'serial' });
test.skip(!accountsFile, 'Set EXACTH2O_CRM_LOCAL_ACCOUNTS to the accounts.env that scripts/crm-local/start.sh wrote.');

const sql = (statement: string) => execFileSync('psql', [env.DB_URL, '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement], { stdio: 'pipe' }).toString().trim();
const reseed = () => execFileSync('psql', [env.DB_URL, '-q', '-v', 'ON_ERROR_STOP=1', '-f', resolve(here, '../../scripts/crm-local/seed.sql')], { stdio: 'pipe' });
// The public rate limiter (five requests in ten minutes for one address) remembers earlier tests and runs.
const clearRateLimits = () => sql('delete from public.public_submission_rate_limits');
const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json' };

test.beforeAll(async () => {
  env = Object.fromEntries(readFileSync(accountsFile!, 'utf8').split('\n').filter(line => line.includes('='))
    .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).replace(/^'|'$/g, '')]));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(env.API_URL) || !/@127\.0\.0\.1:\d+\//.test(env.DB_URL)) throw new Error('These tests only run against the local stack.');
  localFunction = `${env.API_URL}/functions/v1/submit-quote`;
  const probe = await fetch(localFunction, { method: 'OPTIONS', headers: { Origin: siteOrigin } }).catch(() => null);
  if (probe?.status !== 204) throw new Error('The local submit-quote function is not being served. Start it as scripts/crm-local/README.md describes.');
  reseed();
  clearRateLimits();
  mkdirSync(shots, { recursive: true });
  // The public site as it is published: static files from the repository root, on an origin the function allows.
  server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', siteOrigin).pathname);
    let file = normalize(resolve(site, `.${path}`));
    if (!file.startsWith(site + sep)) { response.writeHead(403).end(); return; }
    if (!extname(file) && existsSync(`${file}.html`)) file = `${file}.html`;
    if (!existsSync(file) || !statSync(file).isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((done, failed) => server.once('error', failed).listen(8123, '127.0.0.1', done));
});
test.beforeEach(() => clearRateLimits());
test.afterAll(async () => {
  if (server) await new Promise(done => server.close(done));
  if (env.DB_URL) { clearRateLimits(); reseed(); }
});

const quotes = (where = 'true') => Number(sql(`select count(*) from public.quote_requests where project_id = '${project}' and email like '%@website-test.example.invalid' and ${where}`));
const post = (body: unknown, headers: Record<string, string> = {}) => fetch(localFunction, { method: 'POST',
  headers: { 'content-type': 'application/json', Origin: siteOrigin, ...headers }, body: JSON.stringify(body) });
const signIn = async (who: string) => (await (await fetch(`${env.API_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: env.ANON_KEY, 'content-type': 'application/json' },
  body: JSON.stringify({ email: env[`${who}_EMAIL`], password: env[`${who}_PASSWORD`] }) })).json()) as { access_token: string };

/**
 * The published form posts to the production function's address. Here that one address is answered
 * by the local function instead, and nothing else outside this machine is allowed to load.
 */
async function localOnly(page: Page, options: { loseFirstAnswer?: boolean } = {}) {
  const refused: string[] = [];
  let lose = options.loseFirstAnswer === true;
  let calls = 0;
  await page.route(url => url.hostname !== '127.0.0.1', async route => {
    const request = route.request();
    if (request.url() !== productionFunction) { refused.push(request.url()); await route.abort(); return; }
    calls += 1;
    firstSubmission ||= request.postData() ?? '';
    const answer = await route.fetch({ url: localFunction });
    // The function has saved the request; the visitor's browser never hears back.
    if (lose) { lose = false; await route.abort('connectionreset'); return; }
    await route.fulfill({ response: answer });
  });
  return { refused, calls: () => calls };
}

async function fillForm(page: Page, person: { name: string; email: string; organization: string }) {
  await page.goto(`${siteOrigin}/quote.html`);
  await page.selectOption('#application', 'Controlled Environment Research');
  await page.fill('#name', person.name);
  await page.fill('#email', person.email);
  await page.getByText('More details', { exact: true }).click();
  await page.fill('#org', person.organization);
  await page.selectOption('#timeline', '3-6 months');
  await page.fill('#message', 'Synthetic request for a 24-pot system. Not a real inquiry.');
}

test('the published quote form saves one request, one inbox thread and one CRM intake row, and sends no email', async ({ page }) => {
  const { refused, calls } = await localOnly(page);
  await fillForm(page, { name: 'Website Tester One', email: 'one@website-test.example.invalid', organization: 'Synthetic Website Lab' });
  await page.screenshot({ path: `${shots}/30-website-quote-form-1440.png`, fullPage: true });
  await page.click('#submitBtn');
  // No email provider and no recipients are configured here: the request is saved and the form says so.
  await expect(page.locator('#successMsg')).toHaveText('Request saved. If it is urgent, email support@exacth2o.com.');
  await expect(page.locator('#submitBtn')).toHaveText('Sent');
  expect(calls()).toBe(1);
  expect(refused.filter(url => /supabase|resend/i.test(url))).toEqual([]);

  expect(quotes()).toBe(1);
  const row = sql(`select name || '|' || coalesce(organization, '') || '|' || application || '|' || coalesce(timeline, '') || '|' || status || '|' || notification_status || '|' ||
    coalesce(notification_error, '') || '|' || coalesce(resend_id, 'none') || '|' || (submission_fingerprint is not null) || '|' || coalesce(origin, '')
    from public.quote_requests where email = 'one@website-test.example.invalid'`);
  expect(row).toBe(`Website Tester One|Synthetic Website Lab|Controlled Environment Research|3-6 months|new|failed|Quote notification recipients are missing or invalid|none|true|${siteOrigin}`);
  expect(sql(`select count(*) from public.support_threads thread join public.quote_requests quote on quote.id = thread.quote_request_id where quote.email = 'one@website-test.example.invalid'`)).toBe('1');
  expect(sql(`select intake.status || '|' || (intake.received_at = quote.created_at) || '|' || (intake.opportunity_id is null)
    from public.crm_quote_intake intake join public.quote_requests quote on quote.id = intake.quote_request_id where quote.email = 'one@website-test.example.invalid'`)).toBe('unassigned|true|true');
});

test('a second click, a resubmission and a lost answer never make a second request', async ({ page }) => {
  // The same person sends the same form again within minutes.
  expect(JSON.parse(firstSubmission)).toMatchObject({ name: 'Website Tester One', email: 'one@website-test.example.invalid', honey: '' });
  const again = await post(JSON.parse(firstSubmission));
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ ok: true, duplicate: true });
  expect(quotes()).toBe(1);
  expect(sql('select count(*) from public.crm_quote_intake intake join public.quote_requests quote on quote.id = intake.quote_request_id where quote.email like \'%@website-test.example.invalid\'')).toBe('1');

  // The function saves the request but its answer never reaches the browser. The form lets the
  // visitor retry, and the retry is recognized as the same request.
  const { calls } = await localOnly(page, { loseFirstAnswer: true });
  await fillForm(page, { name: 'Website Tester Two', email: 'two@website-test.example.invalid', organization: 'Synthetic Retry Lab' });
  await page.click('#submitBtn');
  await expect(page.locator('#errorMsg')).toHaveText('Not sent. Email support@exacth2o.com.');
  expect(quotes(`email = 'two@website-test.example.invalid'`)).toBe(1);
  await expect(page.locator('#submitBtn')).toBeEnabled();
  await page.click('#submitBtn');
  await expect(page.locator('#successMsg')).toBeVisible();
  expect(calls()).toBe(2);
  expect(quotes(`email = 'two@website-test.example.invalid'`)).toBe(1);
  expect(sql(`select count(*) from public.crm_quote_intake intake join public.quote_requests quote on quote.id = intake.quote_request_id where quote.email = 'two@website-test.example.invalid'`)).toBe('1');
  expect(sql(`select count(*) from public.support_threads thread join public.quote_requests quote on quote.id = thread.quote_request_id where quote.email = 'two@website-test.example.invalid'`)).toBe('1');

  // Two identical submissions at the same moment.
  const body = { name: 'Website Tester Three', email: 'three@website-test.example.invalid', phone: '', organization: 'Synthetic Race Lab',
    application: 'Other', timeline: '', message: 'Synthetic simultaneous request.', sourceUrl: `${siteOrigin}/quote.html` };
  const [first, second] = await Promise.all([post(body), post(body)]);
  expect([first.status, second.status]).toEqual([200, 200]);
  expect(quotes(`email = 'three@website-test.example.invalid'`)).toBe(1);
  expect(sql(`select count(*) from public.crm_quote_intake intake join public.quote_requests quote on quote.id = intake.quote_request_id where quote.email = 'three@website-test.example.invalid'`)).toBe('1');
});

test('bots, other origins, incomplete forms and floods are turned away and leave nothing behind', async () => {
  const before = quotes();
  const good = { name: 'Website Tester Four', email: 'four@website-test.example.invalid', application: 'Other', message: 'Synthetic.', sourceUrl: `${siteOrigin}/quote.html` };
  // A filled honeypot is answered politely and dropped.
  const bot = await post({ ...good, honey: 'filled by a bot' });
  expect([bot.status, await bot.json()]).toEqual([200, { ok: true }]);
  expect((await post(good, { Origin: 'https://not-exacth2o.example.invalid' })).status).toBe(403);
  expect((await post({ ...good, email: 'not-an-email' })).status).toBe(400);
  expect((await post({ ...good, message: '' })).status).toBe(400);
  expect((await fetch(localFunction, { method: 'GET', headers: { Origin: siteOrigin } })).status).toBe(405);
  expect(quotes()).toBe(before);
  // Five different requests from one address are accepted in ten minutes; the sixth is not.
  clearRateLimits();
  const statuses: number[] = [];
  for (let n = 1; n <= 6; n++) statuses.push((await post({ ...good, message: `Synthetic flood ${n}.` })).status);
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  expect(quotes(`email = 'four@website-test.example.invalid'`)).toBe(5);
  // The staff-only retry of a failed notification: refused without a session and for a non-staff member.
  const id = sql(`select id from public.quote_requests where email = 'one@website-test.example.invalid'`);
  expect((await post({ action: 'retry_sales_email', requestId: id })).status).toBe(401);
  for (const who of ['VIEWER', 'RESEARCHER', 'UNLISTED_ADMIN', 'OTHER']) {
    const denied = await post({ action: 'retry_sales_email', requestId: id }, { Authorization: `Bearer ${(await signIn(who)).access_token}`, apikey: env.ANON_KEY });
    expect(denied.status, who).toBe(403);
  }
  // Staff may retry; with no recipients configured nothing is sent and the request stays marked failed.
  const retry = await post({ action: 'retry_sales_email', requestId: id }, { Authorization: `Bearer ${(await signIn('BERKLEY')).access_token}`, apikey: env.ANON_KEY });
  expect(retry.status).toBe(200);
  expect((await retry.json()).warning).toBe('Quote was saved, but email notifications are not configured yet.');
  expect(sql(`select notification_status || '|' || coalesce(resend_id, 'none') from public.quote_requests where id = '${id}'`)).toBe('failed|none');
});

test('staff see the website request in Quotes and in the pipeline queue, and assign it to an owner once', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, baseURL: 'http://127.0.0.1:4760' });
  await context.addInitScript(value => localStorage.setItem('sb-127-auth-token', value), JSON.stringify(await signIn('BERKLEY')));
  const page = await context.newPage();
  await page.goto('/?view=support');
  // The existing inbox still lists it, with its failed notification.
  const support = page.getByRole('region', { name: 'Sales and support' });
  await expect(support.getByText('Website Tester One')).toBeVisible();
  await page.screenshot({ path: `${shots}/31-website-request-in-quotes-1440.png`, fullPage: true });
  await support.getByRole('button', { name: 'Open sales pipeline' }).click();
  const queue = page.getByRole('region', { name: 'Website requests to assign' });
  // 2 seeded + testers one, two, three and five from tester four.
  await expect(queue.getByRole('heading')).toHaveText('Website requests to assign · 10 · newest first');
  await queue.getByRole('button', { name: 'Assign the request from Website Tester One' }).click();
  const form = page.locator('dialog.crm-editor');
  await expect(form.getByLabel('Organization')).toHaveValue('Synthetic Website Lab');
  await expect(form.getByLabel('Contact name')).toHaveValue('Website Tester One');
  await expect(form.getByLabel('Lead source')).toHaveValue('website_quote');
  await form.getByLabel('Owner').selectOption({ label: 'EJ' });
  await form.getByLabel('Next action').fill('Reply to the website request');
  await form.getByLabel('Due date').fill('2026-12-22');
  await form.getByRole('button', { name: 'Save lead' }).click();
  const panel = page.locator('dialog.crm-panel');
  await expect(panel.getByRole('heading', { name: 'Synthetic Website Lab' })).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Related quote requests' })).toContainText('Controlled Environment Research');
  await expect(panel).toContainText('EJ');
  await page.screenshot({ path: `${shots}/32-website-request-assigned-1440.png` });
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(queue.getByRole('heading')).toHaveText('Website requests to assign · 9 · newest first');
  await expect(queue.getByRole('button', { name: 'Assign the request from Website Tester One' })).toHaveCount(0);
  expect(sql(`select intake.status || '|' || lead.source || '|' || (select split_part(email, '@', 1) from auth.users where id = lead.owner_id) || '|' || lead.stage
    from public.crm_quote_intake intake join public.quote_requests quote on quote.id = intake.quote_request_id
    join public.crm_leads lead on lead.id = intake.opportunity_id where quote.email = 'one@website-test.example.invalid'`)).toBe('assigned|website_quote|ej|quote_requested');
  // A second lead cannot claim the same request, whoever asks.
  const id = sql(`select id from public.quote_requests where email = 'one@website-test.example.invalid'`);
  const second = await fetch(`${env.API_URL}/rest/v1/rpc/crm_write_lead`, { method: 'POST',
    headers: { apikey: env.ANON_KEY, authorization: `Bearer ${(await signIn('EJ')).access_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_project_id: project, p_request_id: crypto.randomUUID(), p_action: 'create', p_opportunity_id: null, p_expected_version: null,
      p_lead: { organization: 'Synthetic Website Lab', title: 'Second claim', source: 'website_quote', stage: 'quote_requested', next_action: 'x', due_on: '2026-12-22', quote_request_id: id } }) });
  expect(second.status).toBeGreaterThanOrEqual(400);
  expect(sql(`select count(*) from public.crm_quote_intake where quote_request_id = '${id}'`)).toBe('1');
  // The request is still under Quotes on Sales & support.
  await page.getByRole('button', { name: 'Sales & support' }).click();
  await expect(page.getByRole('region', { name: 'Sales and support' }).getByText('Website Tester One')).toBeVisible();
  await context.close();
});
