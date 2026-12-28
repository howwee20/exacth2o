import { test, expect, type Page } from '@playwright/test';

async function openSavedViews(page: Page) {
  const toggle = page.getByRole('button', {name:'Pots',exact:true});
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await page.getByText('Saved views', {exact:true}).click();
}

test.beforeEach(async ({page}) => { await page.clock.setFixedTime(new Date('2026-10-13T20:00:00Z')); });
const sizes = [{width:320,height:568},{width:390,height:844},{width:768,height:1024},{width:1366,height:768},{width:1920,height:1080},{width:3440,height:1440}];
for (const size of sizes) test(`page fit ${size.width}`, async ({page}, info) => {
  await page.setViewportSize(size);
  for (const route of ['/', '/applications','/about','/support','/quote','/privacy','/terms','/data-access','/portal','/demo','/demo?experiment=experiment-2','/demo?experiment=experiment-2&tab=record','/demo?view=bench','/demo?view=trends']) {
    await page.goto(route);
    await expect(page.locator(route === '/portal' ? 'h2' : 'h1').first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    const exportButton = page.locator('.px-exp-head').getByRole('button',{name:'Export',exact:true});
    if (route==='/demo?experiment=experiment-2') {
      await openSavedViews(page);
      await expect(page.getByRole('combobox',{name:'Saved view'})).toBeVisible();
      await expect(page.getByText('Toggle a pot to compare. Open its details with the arrow.')).toHaveCount(0);
      await exportButton.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await page.getByRole('dialog').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
      await page.keyboard.press('Escape');
    }
    if (route==='/portal') {
      expect(await page.locator('h2').first().evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThan(65);
    }
  }
  await page.goto('/demo?experiment=experiment-2');
  await openSavedViews(page);
  await expect(page.getByRole('combobox',{name:'Saved view'})).toBeVisible();
  await page.evaluate(() => document.documentElement.style.fontSize='200%');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await info.attach(`text-zoom-${size.width}`, {body:await page.screenshot(),contentType:'image/png'});
});
for (const size of [sizes[1], sizes[3], sizes[5]]) test(`visual baseline ${size.width}`, async ({page}) => {
  await page.setViewportSize(size);
  for (const [name,route] of [['home','/'],['traces','/demo?experiment=experiment-2'],['sign-in','/portal']]) {
    await page.goto(route);
    await expect(page.locator(name==='sign-in' ? 'h2' : 'h1').first()).toBeVisible();
    if(name==='traces') await expect(page.locator('.px-pots-panel')).toBeHidden();
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`${name}-${size.width}.png`, {animations:'disabled',maxDiffPixelRatio:0.015});
  }
});
test('home shows the equipment and brings the trace graph into the next section', async ({page}) => {
  await page.setViewportSize({width:1440,height:1000});
  await page.goto('/');
  await expect(page.locator('.cinema-slide.is-active img')).toHaveAttribute('alt', /^Overhead view of research pots/);
  await expect(page.locator('main > section').nth(1)).toHaveId('autocalibration');
  const explore = page.getByRole('link', { name: 'Explore the system', exact: true });
  await expect(explore).toHaveAttribute('href', '#autocalibration');
  await explore.click();
  await expect(page.locator('#homepage-trace-chart')).toBeInViewport();
  const byGroup = page.getByRole('button', { name: 'By group', exact: true });
  await byGroup.click();
  await expect(byGroup).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.trace-group-card').first()).toBeInViewport();
  await byGroup.click();
  await expect(page.locator('#homepage-trace-chart')).toBeVisible();
});

test('deferred data and saved comparisons', async ({page}) => {
  const loaded: string[]=[]; page.on('request',request => loaded.push(request.url()));
  await page.goto('/demo');
  await expect(page.getByRole('link',{name:'Drought response',exact:true})).toBeVisible();
  expect(loaded.some(url => /\/App-[^/]+\.js/.test(url))).toBe(false);
  await page.getByRole('link',{name:'Recovery after drought',exact:true}).click();
  await openSavedViews(page);
  await expect(page.getByRole('combobox',{name:'Saved view'})).toBeVisible();
  expect(loaded.some(url => /\/App-[^/]+\.js/.test(url))).toBe(true);
  await page.getByRole('combobox',{name:'Saved view'}).selectOption({label:'Early vs delayed recovery'});
  await expect(page.getByRole('button',{name:'Pots',exact:true})).toContainText('12 shown');
  await page.getByRole('button',{name:'Save view',exact:true}).click();
  await page.getByRole('textbox',{name:'View name'}).fill('Recovery review');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await page.reload();
  await openSavedViews(page);
  await page.getByRole('combobox',{name:'Saved view'}).selectOption({label:'Recovery review'});
  await expect(page.getByRole('button',{name:'Pots',exact:true})).toContainText('12 shown');
  await page.getByRole('button',{name:'Remove saved view'}).click();
  await page.locator('.control-panel').scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0,450));
  await expect(page.getByLabel('Current experiment', {exact:true})).toBeVisible();
  await page.getByLabel('Current experiment',{exact:true}).getByRole('button',{name:'Export'}).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto('/demo?experiment=experiment-1');
  await expect(page.getByText('Experiment details',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('navigation',{name:'Experiment sections'})).toHaveCount(0);
});

test('mobile Applications embed loads the current release and returns home inline', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(() => {
    window.addEventListener('message', event => {
      if (event.data?.type === 'exacth2o-demo' && event.data?.name === 'demo_ready') {
        const root = document.documentElement;
        root.dataset.demoReadyCount = String(Number(root.dataset.demoReadyCount ?? 0) + 1);
      }
    });
  });
  await page.goto('/applications');
  const frameElement=page.locator('iframe.portal-demo-frame');
  await expect(frameElement).toHaveAttribute('src',/index\.html\?v=[a-f0-9]+/);
  await frameElement.scrollIntoViewIfNeeded();
  const frame=page.frameLocator('iframe.portal-demo-frame');
  // The embed opens on a running experiment's graph.
  await expect(frame.getByRole('heading',{name:'Drought response',exact:true})).toBeVisible();
  await expect(frame.getByLabel('Pot traces',{exact:true})).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-demo-ready-count','1');
  await expect(frame.getByRole('button',{name:'Pots',exact:true})).toHaveAttribute('aria-expanded','false');
  // Home is one click away: two benches, each with its own experiment.
  await frame.getByRole('link',{name:'← Home',exact:true}).click();
  await expect(frame.getByRole('link',{name:'Drought response',exact:true})).toBeVisible();
  await frame.getByRole('link',{name:'Recovery after drought',exact:true}).click();
  await expect(frame.getByRole('heading',{name:'Recovery after drought',exact:true})).toBeVisible();
  const potsToggle = frame.getByRole('button',{name:'Pots',exact:true});
  if (await potsToggle.isVisible()) await potsToggle.click();
  await frame.getByText('Saved views',{exact:true}).click();
  await frame.getByRole('combobox',{name:'Saved view'}).selectOption({label:'Early vs delayed recovery'});
  await expect(potsToggle).toContainText('12 shown');
  await frame.getByRole('link',{name:'← Home',exact:true}).click();
  await expect(frame.getByRole('link',{name:'Recovery after drought',exact:true})).toBeVisible();
});

const dryFooter = 'M600 250H1040V260H600Z';
/** Jumps close to the page bottom, which must not move the water, then turns the wheel the rest of the way. */
async function swipeToFooter(page: Page, step: number, gapMs: number) {
  const level = page.locator('.brand-water-level');
  await page.evaluate(() => window.scrollTo({top:document.documentElement.scrollHeight - innerHeight - 500,behavior:'instant'}));
  await page.waitForTimeout(400);
  await expect(level).toHaveAttribute('d', dryFooter);
  // One turn more than the 500 pixels need, so the swipe is steady to the end.
  for (let gone = 0; gone <= 500; gone += step) { await page.mouse.wheel(0, step); await page.waitForTimeout(gapMs); }
  await expect.poll(() => level.getAttribute('d')).not.toBe(dryFooter);
}
/** The highest the water's surface gets before it drains; smaller is higher. */
const highestWater = (page: Page) => page.locator('.brand-water-level').evaluate((path, dry) => new Promise<number>((resolve) => {
  let top = Infinity;
  const look = () => {
    const d = path.getAttribute('d')!;
    if (d === dry) { resolve(top); return; }
    top = Math.min(top, ...[...d.split('Z')[0].matchAll(/[ML]\d+ ([\d.]+)/g)].map((match) => Number(match[1])));
    requestAnimationFrame(look);
  };
  look();
}), dryFooter);

test('footer water rises with the swipe, drains once, and replays after leaving view', async ({page}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.goto('/');
  const level = page.locator('.brand-water-level');
  await swipeToFooter(page, 50, 50);
  const gentle = await highestWater(page);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(150);
  await expect(level).toHaveAttribute('d', dryFooter);

  await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
  await expect(page.locator('.brand-finale')).not.toBeInViewport();
  await swipeToFooter(page, 900, 16);
  const hard = await highestWater(page);
  // A hard swipe covers the letters, which begin at about 36.
  expect(hard).toBeLessThan(36);
  expect(gentle).toBeGreaterThan(hard + 60);
});

test('footer water stops when it leaves view', async ({page}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.goto('/');
  await swipeToFooter(page, 900, 16);
  await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
  await expect(page.locator('.brand-water-level')).toHaveAttribute('d', dryFooter);
});

test('footer water respects reduced motion, including a change during animation', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  const level = page.locator('.brand-water-level');
  await page.evaluate(() => window.scrollTo({top:document.documentElement.scrollHeight - innerHeight - 500,behavior:'instant'}));
  await page.waitForTimeout(400);
  await page.mouse.wheel(0, 900);
  await expect(page.locator('.brand-finale')).toBeInViewport({ratio:.9});
  await expect(level).toHaveAttribute('d', dryFooter);

  await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
  await page.emulateMedia({reducedMotion:'no-preference'});
  await swipeToFooter(page, 900, 16);
  await page.emulateMedia({reducedMotion:'reduce'});
  await expect(level).toHaveAttribute('d', dryFooter);
});
