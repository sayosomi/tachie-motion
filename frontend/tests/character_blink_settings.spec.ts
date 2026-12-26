import { test, expect, type Page } from "@playwright/test";
import { aPath, bPath, catalog, createGroup, key, loadPsd, mocks } from "./characterGroupFixtures";

async function pair(page: Page) {
  await mocks(page);
  await page.goto("/");
  for (const [name, path] of [["あんこ", aPath], ["ぼぶ", bPath]]) {
    await createGroup(page, name);
    await loadPsd(page, path);
    await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  }
  return catalog(page);
}

test("all registered timings keep separate drafts, saved values and selection", async ({ page }) => {
  const original = await pair(page);
  const nav = page.getByRole("navigation");
  await nav.getByText("セリフ").click();
  await nav.getByText("設定").click();
  const row = (name: string) => page.getByRole("group", { name, exact: true });
  const interval = (name: string) => row(name).getByLabel("間隔（秒）", { exact: true });
  const save = (name: string) => row(name).getByText("瞬き時間を保存", { exact: true }).click();
  await expect(interval("あんこ")).toHaveValue("3");
  await expect(interval("ぼぶ")).toHaveValue("3");
  await interval("あんこ").fill("4.001");
  await interval("ぼぶ").fill("6");
  await save("あんこ");
  await expect(interval("ぼぶ")).toHaveValue("6");
  original.groups[0].draft.collection.blinkTiming.intervalMs = 4001;
  expect(await catalog(page)).toEqual(original);
  page.once("dialog", dialog => dialog.dismiss());
  await nav.getByText("セリフ").click();
  await expect(interval("ぼぶ")).toHaveValue("6");
  await interval("ぼぶ").fill("6.0001");
  await save("ぼぶ");
  await expect(row("ぼぶ")).toContainText("数値が不正");
  expect(await catalog(page)).toEqual(original);
  await interval("ぼぶ").fill("6");
  await save("ぼぶ");
  original.groups[1].draft.collection.blinkTiming.intervalMs = 6000;
  expect(await catalog(page)).toEqual(original);
  await nav.getByText("キャラクター").click();
  await expect(page.getByRole("button", { name: "ぼぶ", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await nav.getByText("設定").click();
  await expect(interval("あんこ")).toHaveValue("4.001");
  await expect(interval("ぼぶ")).toHaveValue("6");
  await page.setViewportSize({ width: 375, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test("missing timing is initialized independently and an empty character remains visible", async ({ page }) => {
  await pair(page);
  await createGroup(page, "未登録");
  const data = await catalog(page);
  delete data.groups[0].draft.collection.blinkTiming;
  await page.evaluate(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key, data });
  await page.reload();
  await page.getByRole("navigation").getByText("設定").click();
  await expect(page.getByRole("group", { name: "未登録", exact: true })).toContainText("立ち絵PSD");
  await expect(page.getByRole("group", { name: "あんこ", exact: true }).getByLabel("間隔（秒）", { exact: true })).toHaveValue("3");
  expect((await catalog(page)).groups[0].draft.collection.blinkTiming.intervalMs).toBe(3000);
});
