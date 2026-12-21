// Disposable Supabase only. The production CRM never receives these fixtures.
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const file = process.env.EXACTH2O_CRM_LOCAL_ACCOUNTS;
test.skip(!file, "Start scripts/crm-local/start.sh first.");
const project = "22222222-2222-4222-8222-222222222222";
const sourceKeys = ["contacts","awards","faculty","moves","platform","papers","hiring"];

for (const width of [1350,390]) test("Research to proposal and lead at " + width, async ({ page }, info) => {
  page.setDefaultTimeout(5300);
  const env = Object.fromEntries(readFileSync(file!, "utf-8").split("\n").filter(line => line.includes("="))
    .map(line => [line.slice(0,line.indexOf("=")),line.slice(line.indexOf("=")+1)]));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(env.API_URL) || !/@127\.0\.0\.1:\d+\//.test(env.DB_URL)) throw Error("Local only");
  const sql = (s:string) => execFileSync("psql", [env.DB_URL,"-qAt","-v","ON_ERROR_STOP=1","-c",s], {stdio:"pipe"}).toString().trim();
  const num = 9000000 + Math.floor(Math.random()*10000000);
  const name = "Researcher " + num;
  const title = "Irrigation " + num;
  const ref = "TEST-" + num;
  sql("insert into public.crm_prospects(project_id,id,source,row_num,source_url,name,institution,fields,headline,search_text,contact_key,match_kind) values " +
    sourceKeys.map(key => "('" + project + "','" + key + ":" + num + "','" + key + "'," + num + ",'https://example.org','" + name + "','Example Institute','{}','Water use','researcher " + num + " example institute water use'," + (key==="contacts"?"null,null":"'contacts:" + num + "','exact'") + ")").join(","));
  const auth = await page.request.post(env.API_URL + "/auth/v1/token?grant_type=password", {
    headers: { apikey: env.ANON_KEY }, data: { email: env.EJ_EMAIL, password: env.EJ_PASSWORD },
  });
  expect(auth.ok()).toBeTruthy();
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token",value),await auth.text());
  await page.setViewportSize({width,height:900});
  const checkWidth = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const click = (label: string) => page.getByRole("button",{name:label,exact:true}).click();
  const input = (label:string) => page.getByLabel(label, {exact:true});
  await page.goto("/?view=support");
  await page.getByRole("button",{name:/^Prospects/}).click();
  await input("Search prospects").fill(String(num));
  await expect(page.getByText("1–7 of 7")).toBeVisible();
  for (const source of sourceKeys) {
    await input("Source tab").selectOption(source);
    await expect(page.getByText("1–1 of 1")).toBeVisible();
    await expect(page.getByRole("button",{name,exact:true})).toBeVisible();
  }
  await input("Source tab").selectOption("contacts");
  await expect(page.getByText("1–1 of 1")).toBeVisible();
  await checkWidth();
  await page.screenshot({path:info.outputPath("prospects.png")});
  await click(name);
  await expect(page.getByText("Related records")).toBeVisible();
  await page.getByRole("combobox",{name:"Review",exact:true}).selectOption("shortlist");
  await page.getByRole("textbox",{name:"Notes",exact:true}).fill("Check experiment size");
  await click("Save review");
  await expect(page.getByRole("button",{name:"Save review"})).toHaveCount(0);
  await click("New proposal");
  await input("Proposal title").fill(title);
  await input("Reference").fill(ref);
  await input("Sponsor").fill("Sample grant");
  await input("Funding cycle").fill("2027");
  await input("ExactH2O inclusion confirmed").check();
  await input("Confirmed on").fill("2026-01-01");
  await input("Evidence").fill("Synthetic confirmation");
  await input("Find a contact or lead").fill("green");
  await checkWidth();
  await page.screenshot({path:info.outputPath("proposal.png")});
  await click("Save proposal");
  await expect(page.getByText("Proposal saved.")).toBeVisible();
  await click("Grant proposals");
  await input("Search grant proposals").fill(ref);
  await input("Confirmed only").check();
  await click(title);
  await expect(input("Evidence")).toHaveValue("Synthetic confirmation");
  await page.getByRole("combobox",{name:"Status",exact:true}).selectOption("awarded");
  await click("Save proposal");
  await expect(page.getByRole("table")).toContainText("Awarded");
  await checkWidth();
  await click("Prospects");
  await input("Search prospects").fill(String(num));
  await input("Review filter").selectOption("shortlist");
  await click(name);
  await expect(page.getByRole("textbox",{name:"Notes",exact:true})).toHaveValue("Check experiment size");
  await expect(page.locator("dialog.crm-panel")).toContainText(ref);
  await click("Create lead");
  await expect(input("Contact name")).toHaveValue(name);
  await input("Opportunity").fill(title);
  await input("Next action").fill("Check lab space");
  await input("Due date").fill("2027-01-08");
  await click("Save lead");
  await expect(page.locator("dialog.crm-panel")).toContainText("Check lab space");
  expect(sql("select count(*) from public.crm_proposal_links where prospect_id='contacts:" + num + "'")).toBe("1");
  // Remove just these synthetic source rows after testing to leave the existing lead reseed usable.
  sql("delete from public.crm_proposals where reference='" + ref + "'; delete from public.crm_prospects where row_num=" + num);
});
