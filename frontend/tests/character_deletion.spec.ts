import { libraryOf } from "./libraryFixtures";
import { expect, test } from "@playwright/test";
import { key, legacyKey, aPath, bPath, mocks, loadPsd, createGroup, catalog } from "./characterGroupFixtures";

test("confirmed group removal preserves other drafts and clears only the removed detail URL", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  const remove = page.getByRole("button", { name: "キャラを削除", exact: true });
  await loadPsd(page, aPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  const legacy = await page.evaluate(k => localStorage.getItem(k), legacyKey);
  await createGroup(page, "A");
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  const first = await catalog(page);
  await createGroup(page, "B");
  await loadPsd(page, bPath);
  await page.getByRole("button", { name: "＋ 作成" }).click();
  await expect(page.locator("#preset-name")).toBeVisible();
  const url = page.url();
  expect(url).toContain("preset=");
  const before = await catalog(page);
  await page.getByRole("button", { name: "キャラ名変更" }).click();
  await page.getByLabel("キャラ管理の名前").fill("未確定");
  await expect(remove).toBeDisabled();
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  let prompt = "";
  page.once("dialog", dialog => { prompt = dialog.message(); return dialog.dismiss(); });
  await remove.click();
  expect(prompt).toContain("「B」");
  expect(prompt).toContain("プリセット2件");
  expect(await catalog(page)).toEqual(before);
  expect(page.url()).toBe(url);
  page.once("dialog", dialog => dialog.accept());
  await remove.click();
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  expect(page.url()).not.toContain("preset=");
  expect(await catalog(page)).toEqual(first);
  await page.reload();
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  expect(await catalog(page)).toEqual(first);
  page.once("dialog", dialog => dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^従来の/ })).toHaveCount(0);
  await expect(page.locator("[data-preset-id]")).toHaveCount(0);
  expect(await catalog(page)).toMatchObject({ groups: [], selectedId: null });
  expect(await page.evaluate(k => localStorage.getItem(k), legacyKey)).toBe(legacy);
  await createGroup(page, "C");
  expect((await catalog(page)).groups[0].draft).toBeNull();
});

test("failed deletion leaves the selected group and its draft intact", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  await createGroup(page, "A");
  await loadPsd(page, aPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  const before = await catalog(page);
  await page.evaluate(k => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === k) throw new Error("storage unavailable");
      return write.call(this, name, value);
    };
  }, key);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "キャラを削除" }).click();
  await expect(page.getByRole("alert")).toContainText("storage unavailable");
  expect(await catalog(page)).toEqual(before);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
});

test("late PSD response cannot revive a deleted group or overwrite its namesake", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  await createGroup(page, "A");
  const oldId = (await catalog(page)).selectedId;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/psd", async route => {
    await hold;
    await route.fallback();
  }, { times: 1 });
  const pending = page.waitForRequest(r => r.url().endsWith("/api/psd"));
  await loadPsd(page, aPath);
  const request = await pending;
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "キャラを削除" }).click();
  await createGroup(page, "A");
  await loadPsd(page, bPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  const saved = await catalog(page);
  expect(saved.selectedId).not.toBe(oldId);
  expect(saved.groups[0].draft.path).toBe(bPath);
  release();
  await (await request.response())!.finished();
  await page.reload();
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  expect(await catalog(page)).toEqual(saved);
});

async function importSameProfile(page: import("@playwright/test").Page) {
  const { path, fingerprint, collection } = (await catalog(page)).groups[0].draft;
  const profile = { format: "tachie-motion-character-profile", version: 2,
    source: { path, fingerprint, layerPaths: ["0", "1"] }, collection };
  const library = libraryOf(profile);
  library.characters[0].name = "A";
  library.characters.push({ id: "b", name: "B", profile });
  library.selectedId = "b";
  page.once("dialog", d => d.accept());
  await expect(page.locator("#character-profile-file")).toBeEnabled();
  await page.locator("#character-profile-file").setInputFiles({
    name: "b.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(library)),
  });
  await expect(page.getByRole("button", { name: "B", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
}

test("history failure after deletion keeps the committed selection editable even with shared preset IDs", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  await createGroup(page, "A");
  await loadPsd(page, aPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  await importSameProfile(page);
  await page.getByRole("button", { name: "詳細を編集" }).click();
  await expect(page.locator("#preset-name")).toBeVisible();
  await page.evaluate(() => {
    history.replaceState = () => { throw new DOMException("rate limited", "SecurityError"); };
  });
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "キャラを削除" }).click();
  await expect(page.getByRole("alert")).toContainText("変更は保存しました");
  await expect(page.getByRole("button", { name: "A", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  expect((await catalog(page)).groups).toHaveLength(1);
  await page.getByRole("button", { name: "セリフ", exact: true }).click();
  await page.getByRole("button", { name: "キャラクター", exact: true }).click();
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  await createGroup(page, "C");
  expect((await catalog(page)).groups[1].name).toBe("C");
});

test("back selects a detail only for the character that created the history entry", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  await createGroup(page, "A");
  await loadPsd(page, aPath);
  const cards = page.locator("[data-preset-id]");
  await expect(cards).toHaveCount(1);
  await importSameProfile(page);
  await page.getByRole("button", { name: "詳細を編集" }).click();
  const detail = page.url();
  await page.getByRole("button", { name: "← 一覧へ" }).click();
  await page.goBack();
  await expect(page.locator("#preset-name")).toBeVisible();
  await page.goForward();
  await expect(cards).toHaveCount(1);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "キャラを削除" }).click();
  await expect(page.getByRole("button", { name: "A", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(page).toHaveURL(detail);
  await expect(cards).toHaveCount(1);
  await page.reload();
  await expect(cards).toHaveCount(1);
});
