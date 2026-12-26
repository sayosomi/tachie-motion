import { libraryOf } from "./libraryFixtures";
import { expect, test } from "@playwright/test";
import { createPreset } from "../src/presetModel";
import { serializeCharacterProfile } from "../src/characterProfile";
import { aPath, bPath, catalog, createGroup, legacyKey, loadPsd, mocks, response } from "./characterGroupFixtures";

for (const screen of ["セリフ", "設定"]) {
  test(`pending rename requires confirmation before leaving for ${screen}`, async ({ page }) => {
    await page.goto("/");
    await createGroup(page, "A");
    const initial = await catalog(page);
    await page.getByRole("button", { name: "キャラ名変更" }).click();
    const input = page.getByLabel("キャラ管理の名前");
    await input.fill("編集中");
    const tab = page.getByRole("navigation").getByRole("button", { name: screen });
    page.once("dialog", dialog => dialog.dismiss());
    await tab.click();
    await expect(input).toHaveValue("編集中");
    page.once("dialog", dialog => dialog.accept());
    await tab.click();
    await expect(tab).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("navigation").getByText("キャラクター").click();
    await expect(page.getByRole("button", { name: "A", exact: true })).toBeVisible();
    await expect(input).toHaveCount(0);
    expect(await catalog(page)).toEqual(initial);
  });
}

for (const source of ["PSD", "JSON"]) {
  test(`late legacy ${source} cannot replace a new session or its detail URL`, async ({ page }) => {
    await mocks(page);
    await page.goto("/");
    const pending = page.waitForRequest(r => r.url().endsWith("/api/psd"));
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/psd", async route => {
      await hold;
      await route.fulfill({ json: response(aPath) });
    }, { times: 1 });
    if (source === "PSD") {
      await loadPsd(page, aPath);
    } else {
      const { layers, fingerprint } = response(aPath);
      const preset = createPreset("A", layers);
      const json = serializeCharacterProfile(aPath, fingerprint, layers, { items: [preset], defaultId: preset.id });
      await expect(page.locator("#character-profile-file")).toBeEnabled();
      await page.locator("#character-profile-file").setInputFiles({
        name: "a.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(libraryOf(JSON.parse(json)))),
      });
    }
    const request = await pending;
    if (source === "JSON") await expect(page.getByRole("navigation").getByText("設定")).toBeDisabled();
    await page.getByRole("button", { name: "セリフ", exact: true }).click();
    await page.getByRole("button", { name: "キャラクター", exact: true }).click();
    await loadPsd(page, bPath);
    await page.getByRole("button", { name: "＋ 作成" }).click();
    await page.locator("#preset-name").fill("新規編集");
    await page.locator("#preset-name").press("Tab");
    const read = () => page.evaluate(key => localStorage.getItem(key), legacyKey);
    const saved = await read();
    expect(saved).toContain("新規編集");
    const url = page.url();
    release();
    await (await request.response())!.finished();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(await read()).toBe(saved);
    expect(page.url()).toBe(url);
    await page.reload();
    await expect(page.locator("#preset-name")).toHaveValue("新規編集");
  });
}

for (const fail of [false, true]) {
  test(`first registration waits for recovery and handles ${fail ? "failure" : "success"}`, async ({ page }) => {
    await mocks(page);
    await page.goto("/");
    await loadPsd(page, aPath);
    await page.getByRole("button", { name: "＋ 作成" }).click();
    await page.locator("#preset-name").fill("今日の作業");
    await page.locator("#preset-name").press("Tab");
    const saved = await page.evaluate(k => localStorage.getItem(k), legacyKey);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/psd", async route => {
      await hold;
      if (fail) await route.abort();
      else await route.fallback();
    }, { times: 1 });
    await page.reload();
    await page.getByRole("button", { name: "＋ キャラ追加" }).click();
    await page.getByLabel("キャラ管理の名前").fill("A");
    const submit = page.getByRole("button", { name: "確定", exact: true });
    await expect(submit).toBeDisabled();
    release();
    await expect(submit).toBeEnabled();
    if (fail) {
      let prompt = "";
      page.once("dialog", d => { prompt = d.message(); return d.dismiss(); });
      await submit.click();
      expect(prompt).toContain("復元できません");
      await expect(submit).toBeVisible();
      expect(await catalog(page)).toBeNull();
      expect(await page.evaluate(k => localStorage.getItem(k), legacyKey)).toBe(saved);
    } else {
      await submit.click();
      expect((await catalog(page)).groups[0].draft).toEqual(JSON.parse(saved!));
      await page.reload();
      await expect(page.getByText("今日の作業", { exact: true })).toBeVisible();
    }
  });
}
