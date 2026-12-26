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
  await expect(interval("あんこ")).toHaveValue("6");
  await expect(interval("ぼぶ")).toHaveValue("6");
  await interval("あんこ").fill("4.001");
  await interval("ぼぶ").fill("8");
  await save("あんこ");
  await expect(interval("ぼぶ")).toHaveValue("8");
  original.groups[0].draft.collection.blinkTiming.intervalMs = 4001;
  expect(await catalog(page)).toEqual(original);
  page.once("dialog", dialog => dialog.dismiss());
  await nav.getByText("セリフ").click();
  await expect(interval("ぼぶ")).toHaveValue("8");
  await interval("ぼぶ").fill("6.0001");
  await save("ぼぶ");
  await expect(row("ぼぶ")).toContainText("数値が不正");
  expect(await catalog(page)).toEqual(original);
  await interval("ぼぶ").fill("8");
  await save("ぼぶ");
  original.groups[1].draft.collection.blinkTiming.intervalMs = 8000;
  expect(await catalog(page)).toEqual(original);
  await nav.getByText("キャラクター").click();
  await expect(page.getByRole("button", { name: "ぼぶ", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await nav.getByText("設定").click();
  await expect(interval("あんこ")).toHaveValue("4.001");
  await expect(interval("ぼぶ")).toHaveValue("8");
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
  await expect(page.getByRole("group", { name: "あんこ", exact: true }).getByLabel("間隔（秒）", { exact: true })).toHaveValue("6");
  expect((await catalog(page)).groups[0].draft.collection.blinkTiming.intervalMs).toBe(6000);
});

test("saving and resetting blink timing immediately updates only the matching cast member", async ({ page }) => {
  await page.addInitScript(() => Object.assign(window, {
    showSaveFilePicker: async () => ({ name: "production.json", createWritable: async () => ({
      write: async (text: string) => sessionStorage.setItem("project", text), close: async () => {},
    }) }),
  }));
  await pair(page);
  const nav = page.getByRole("navigation");
  await nav.getByText("セリフ").click();
  await page.getByRole("button", { name: "全員を追加" }).click();
  await expect(page.locator("[data-production-character]")).toHaveCount(2);
  await nav.getByText("設定").click();
  const saveProject = async () => {
    await page.getByRole("button", { name: "制作JSONを保存" }).click();
    await expect(page.getByText(/複数キャラ制作プロジェクトを保存しました/)).toBeVisible();
    return page.evaluate(() => JSON.parse(sessionStorage.project));
  };
  const before = await saveProject();
  const row = page.getByRole("group", { name: "あんこ", exact: true });
  await row.getByLabel("間隔（秒）", { exact: true }).fill("9");
  await row.getByLabel("最初の瞬きの目安（秒）").fill("2.5");
  await row.getByText("瞬き時間を保存", { exact: true }).click();
  const expected = structuredClone(before);
  Object.assign(expected.characters[0].profile.collection.blinkTiming, { intervalMs: 9000, phaseMs: 2500 });
  expect(await saveProject()).toEqual(expected);
  await page.evaluate(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === key) {
        Storage.prototype.setItem = original;
        throw new DOMException("full", "QuotaExceededError");
      }
      original.call(this, k, v);
    };
  }, key);
  await row.getByText("初期値に戻す", { exact: true }).click();
  await expect(row).toContainText("保存できませんでした");
  await expect(row.getByLabel("間隔（秒）", { exact: true })).toHaveValue("9");
  expect(await saveProject()).toEqual(expected);
  await row.getByText("初期値に戻す", { exact: true }).click();
  await expect(row.getByLabel("間隔（秒）", { exact: true })).toHaveValue("6");
  await expect(row.getByLabel("最初の瞬きの目安（秒）")).toHaveValue("3");
  expect((await catalog(page)).groups[0].draft.collection.blinkTiming).toEqual(before.characters[0].profile.collection.blinkTiming);
  await nav.getByText("セリフ").click();
  expect(await saveProject()).toEqual(before);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#production-project-input").setInputFiles({
    name: "older.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(expected)),
  });
  await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
  expect(await saveProject()).toEqual(expected);
  await nav.getByText("設定").click();
  await expect(page.getByText(/セリフにも反映しました/)).toHaveCount(0);

  // Matching IDs alone cannot authorize a different PSD.
  const different = structuredClone(expected);
  different.characters[0].profile = structuredClone(expected.characters[1].profile);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#production-project-input").setInputFiles({
    name: "changed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(different)),
  });
  await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
  const resetB = page.getByRole("group", { name: "ぼぶ", exact: true }).getByText("初期値に戻す", { exact: true });
  await resetB.click();
  await expect(page.getByText(/セリフにも反映しました/)).toBeVisible();
  await row.getByText("初期値に戻す", { exact: true }).click();
  await expect(page.getByText(/PSDが異なるため/)).toBeVisible();
  await expect(page.getByText(/セリフにも反映しました/)).toHaveCount(0);
  await resetB.click();
  await expect(page.getByText(/PSDが異なるため/)).toHaveCount(0);
});
