import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * The Nexora assistant end to end against the Scale Test company (assistant plan,
 * Phase 8). Run against a local server with the synthetic users:
 *
 *   PLAYWRIGHT_USE_EXISTING_WEB=true PLAYWRIGHT_BASE_URL=http://localhost:3000 \
 *   NEXORA_ASSISTANT_USERNAME=… NEXORA_ASSISTANT_PASSWORD=… \
 *   NEXORA_ASSISTANT_RESTRICTED_USERNAME=… NEXORA_ASSISTANT_RESTRICTED_PASSWORD=… \
 *   npx playwright test tests/e2e/assistant.spec.ts
 */
const username = process.env.NEXORA_ASSISTANT_USERNAME;
const password = process.env.NEXORA_ASSISTANT_PASSWORD;
const restrictedUsername = process.env.NEXORA_ASSISTANT_RESTRICTED_USERNAME;
const restrictedPassword = process.env.NEXORA_ASSISTANT_RESTRICTED_PASSWORD;

test.skip(!username || !password, "Set NEXORA_ASSISTANT_USERNAME and NEXORA_ASSISTANT_PASSWORD (Scale Test user).");
test.describe.configure({ mode: "serial" });

/** The company to work in when the user has several (the Scale Test company by default). */
const company = new RegExp(process.env.NEXORA_ASSISTANT_COMPANY ?? "Scale Test");

async function signIn(page: Page, user: string, secret: string, pick: RegExp = company) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Username or email" }).fill(user);
  await page.getByRole("textbox", { name: "Password", exact: true }).fill(secret);
  await page.getByRole("button", { name: /sign in/i }).click();
  const chooser = page.getByRole("heading", { name: "Choose a company" });
  // Users with several companies choose one; others go straight in.
  await Promise.race([
    chooser.waitFor({ state: "visible" }),
    page.waitForURL((url) => !url.pathname.endsWith("/login")),
  ]);
  if (await chooser.isVisible()) await page.getByText(pick).first().click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function openAssistant(page: Page) {
  await page.goto("/#/ai/ai-assistant");
  await expect(page.getByRole("region", { name: "Nexora AI Assistant" })).toBeVisible();
}

const log = (page: Page) => page.getByRole("log", { name: "Chat messages" });
const replies = (page: Page) => log(page).getByRole("article");

async function ask(page: Page, question: string) {
  const count = await replies(page).count();
  await page.getByRole("textbox", { name: "Message Nexora" }).fill(question);
  await page.getByRole("button", { name: "Send" }).click();
  const reply = replies(page).nth(count);
  await expect(reply).not.toContainText("Checking Nexora records…", { timeout: 30_000 });
  return reply;
}

test.describe("Nexora assistant", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, username!, password!);
    await openAssistant(page);
  });

  test("answers from records, follows up, and reopens a conversation without asking again", async ({ page }) => {
    const count = await ask(page, "How many sales orders are there?");
    await expect(count).toContainText(/\d/);
    const order = await ask(page, "Show sales order SO-001");
    await expect(order.getByRole("link", { name: /SO-001/ })).toBeVisible();
    const followUp = await ask(page, "What is its status?");
    await expect(followUp).toContainText(/status/i);

    // Reopening the conversation reads it once and asks nothing again.
    const posted: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() === "POST" && sent.url().includes("/api/v1/assistant/")) posted.push(sent.url());
    });
    await page.reload();
    await openAssistant(page);
    const opened = page.waitForResponse((reply) =>
      /\/api\/v1\/assistant\/conversations\/[0-9a-f-]+\?/.test(reply.url()),
    );
    await page.getByRole("navigation", { name: "Previous conversations" }).getByRole("button").first().click();
    await opened;
    await expect(replies(page)).toHaveCount(3);
    await expect(log(page)).toContainText("SO-001");
    expect(posted).toEqual([]);
  });

  test("picks records from a list by position and follows them up", async ({ page }) => {
    const all = await ask(page, "Show me all my products");
    await expect(all).toContainText(/\d+ products in this company, by code/);
    const first = await ask(page, "Show me the first product");
    await expect(first).toContainText(/The first of \d+ products/);
    await expect(first.getByRole("link")).toHaveCount(1);
    const code = (await first.getByRole("link").locator("strong").textContent())!.trim();
    await expect(await ask(page, "What is its stock?")).toContainText(code);
    const next = await ask(page, "And the next one?");
    await expect(next).toContainText(/The second of \d+ products/);
    await expect(next).not.toContainText(code);
    // After a list, "it" is several records: the assistant asks which one.
    await ask(page, "Show me all my customers");
    await expect(await ask(page, "What is its email?")).toContainText("Show me the first one");
  });

  test("totals sales and revenue for a period, including one with nothing posted yet", async ({ page }) => {
    const thisMonth = await ask(page, "What is the total sales revenue this month?");
    await expect(thisMonth).toContainText(/total sales PKR [\d.]+/);
    await expect(thisMonth).not.toContainText("couldn't find this information");
    const lastMonth = await ask(page, "What is the total sales revenue last month?");
    await expect(lastMonth).toContainText(/posted customer invoices? less \d+ credit notes?/);
    await expect(lastMonth.getByRole("link").first()).toBeVisible();
  });

  test("counts sales orders created this month and tells creation date from order date", async ({ page }) => {
    const created = await ask(page, "How many sales orders were created this month?");
    await expect(created).toContainText(
      /\d+ sales orders? \(any status\) (?:was|were) created in Nexora in this period/,
    );
    await expect(created).toContainText(/By order date, \d+ (?:is|are) dated in this period/);
    await expect(created).not.toContainText("couldn't find this information");
  });

  test("creates a customer only after confirmation and opens the saved record", async ({ page }) => {
    const name = `E2E Traders ${Date.now() % 100000}`;
    await ask(page, `Create a new customer called ${name}`);
    await ask(page, "Ali Raza");
    await ask(page, "+92 300 1234567");
    const invalid = await ask(page, "not-an-email");
    await expect(invalid).toContainText("Not accepted: Enter a valid email address");
    for (const reply of ["accounts@e2e.example", "12 Mall Road, Lahore", "skip"]) await ask(page, reply);
    // Choices are offered as buttons.
    await page.getByRole("button", { name: "PKR", exact: true }).click();
    await expect(replies(page).last()).toContainText("active or inactive");
    await page.getByRole("button", { name: "Active", exact: true }).click();
    const summary = replies(page).last();
    await expect(summary.getByRole("table")).toContainText(name);
    await summary.getByRole("button", { name: "Confirm" }).click();
    await expect(summary).toContainText(/Created customer CUS-\d+/);
    const open = summary.getByRole("link", { name: /^Open CUS-\d+/ });
    await expect(open).toBeVisible();
    await open.click();
    await expect(page).toHaveURL(/#\/sales\/customers\/view%3A/);
    await expect(page.getByText(name).first()).toBeVisible();
  });

  test("cancels a request without saving", async ({ page }) => {
    const started = await ask(page, "Create a new customer called E2E Cancelled Buyer");
    await started.getByRole("button", { name: "Cancel" }).click();
    await expect(started).toContainText("Cancelled. No customer was created.");
    await expect(started.getByRole("button", { name: "Confirm" })).toHaveCount(0);
  });

  test("works from the keyboard and passes an accessibility audit with an action card open", async ({ page }) => {
    const box = page.getByRole("textbox", { name: "Message Nexora" });
    await box.fill("Create a new product called E2E Keyboard Lamp");
    await box.press("Enter");
    const card = replies(page).last();
    await expect(card).toContainText("Is it goods or a service?");
    // The choices are buttons reached with Tab and pressed with Space.
    await page.getByRole("button", { name: "Goods", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(replies(page).last()).toContainText("Which category does it belong to?");
    await box.fill("not a real category");
    await box.press("Enter");
    await expect(replies(page).last()).toContainText("Not accepted:");
    expect((await new AxeBuilder({ page }).include('[aria-label="Nexora AI Assistant"]').analyze()).violations).toEqual(
      [],
    );
    await replies(page).last().getByRole("button", { name: "Cancel" }).click();
    await expect(replies(page).last()).toContainText("Cancelled.");
    await expect(box).toBeFocused();
  });

  test("declines off-topic and non-English questions", async ({ page }) => {
    const offTopic = await ask(page, "What will the weather be in Lahore tomorrow?");
    await expect(offTopic).toContainText(/Nexora/);
    await expect(offTopic.getByRole("link")).toHaveCount(0);
    const urdu = await ask(page, "میری آخری انوائس کون سی ہے؟");
    await expect(urdu).toContainText(/English/);
  });
});

test.describe("Nexora assistant without permission", () => {
  test.skip(!restrictedUsername || !restrictedPassword, "Set NEXORA_ASSISTANT_RESTRICTED_USERNAME and _PASSWORD.");

  test("refuses to start creating a record before asking anything", async ({ page }) => {
    // The restricted user works in another company, where they may read but not create customers.
    await signIn(
      page,
      restrictedUsername!,
      restrictedPassword!,
      new RegExp(process.env.NEXORA_ASSISTANT_RESTRICTED_COMPANY ?? "Synthetic Test"),
    );
    await openAssistant(page);
    const refused = await ask(page, "Create a new customer called Not Allowed Ltd");
    await expect(refused).toContainText("You don't have permission to create customers");
    await expect(refused.getByRole("button", { name: "Confirm" })).toHaveCount(0);
  });
});
