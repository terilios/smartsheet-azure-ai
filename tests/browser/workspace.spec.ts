import { expect, test } from "@playwright/test";

test("open, ask, generate, revise, approve, and see verified results", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByLabel("Sheet ID or URL").fill("123");
  await page.getByRole("button", { name: "Open sheet", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Operations sample", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("How many rows are in this sheet?");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByRole("log")).toContainText("This sheet is ready.");
  const originalConversation = await page
    .getByLabel("Conversation", { exact: true })
    .inputValue();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(
    page.getByLabel("Conversation", { exact: true }),
  ).not.toHaveValue(originalConversation);
  await page
    .getByLabel("Conversation", { exact: true })
    .selectOption(originalConversation);
  await expect(page.getByRole("log")).toContainText(
    "How many rows are in this sheet?",
  );
  await page.getByRole("button", { name: "Batch AI", exact: true }).click();
  await page.getByRole("checkbox", { name: "Input Task", exact: true }).check();
  await page
    .getByRole("checkbox", { name: "Output AI summary", exact: true })
    .check();
  await page
    .getByRole("textbox", { name: "Instructions for each row", exact: true })
    .fill("Summarize this task.");
  await page
    .getByRole("button", { name: "Generate 3 rows", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Review changes", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Review changes", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Approve 3 changes", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Edit AI summary, row 1", exact: true }),
  ).toHaveText("Empty");
  await page
    .getByRole("button", { name: "Edit proposed value 1", exact: true })
    .click();
  await page
    .getByLabel("Proposed value", { exact: true })
    .fill("Reviewed result");
  await page
    .getByRole("button", { name: "Use edited result", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Approve 3 changes", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Save revised preview", exact: true })
    .click();
  await expect(page.getByText("Revision 2.", { exact: false })).toBeVisible();
  await page
    .getByRole("button", { name: "Approve 3 changes", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Edit AI summary, row 1", exact: true }),
  ).toHaveText("Reviewed result", { timeout: 10000 });
  await expect(page.getByLabel("Run history")).toContainText(/completed/i);
  await page
    .getByRole("button", { name: "Edit Reviewed, row 1", exact: true })
    .click();
  await page.getByLabel("New value", { exact: true }).selectOption("true");
  await page.getByRole("button", { name: "Save cell", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Edit Reviewed, row 1", exact: true }),
  ).toHaveText("true", { timeout: 10000 });
  await page.screenshot({
    path: "test-results/workspace-desktop.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("mobile workspace fits and keeps batch controls available", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByLabel("Sheet ID or URL").fill("123");
  await page.getByRole("button", { name: "Open sheet", exact: true }).click();
  await page.getByRole("button", { name: "Batch AI", exact: true }).click();
  await expect(
    page.getByRole("textbox", {
      name: "Instructions for each row",
      exact: true,
    }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(391);
  await page.screenshot({
    path: "test-results/workspace-mobile.png",
    fullPage: true,
  });
});
