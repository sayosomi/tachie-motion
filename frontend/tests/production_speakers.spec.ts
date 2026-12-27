import { expect, test, type Page } from "@playwright/test";
import { matchSpeaker } from "../src/productionSpeakers";
import { aPath, bPath, catalog, createGroup, loadPsd, mocks } from "./characterGroupFixtures";

test("only one distinct character name in the WAV stem qualifies", () => {
  const a = { id: "a", name: "ぼぶ" };
  const b = { id: "b", name: "東 京" };
  const names = [a, b, { id: "ext", name: "wav" }];
  expect(matchSpeaker("/東 京/002_ほ\u3099ふ\u3099_ぼぶ.WAV", names)).toBe("a");
  expect(matchSpeaker("C:\\ぼぶ\\東 京 001.wav", names)).toBe("b");
  expect(matchSpeaker("/ぼぶ/東京.wav", names)).toBeNull();
  expect(matchSpeaker("/tmp/ぼぶ\\東 京.wav", names)).toBeNull();
  expect(matchSpeaker("/tmp/ぼぶ_東 京.wav", names)).toBeNull();
  expect(matchSpeaker("ぼぶ.wav", [a, { id: "other", name: "ぼぶ" }])).toBeNull();
  expect(matchSpeaker("ぼぶ.wav", [a, { id: "short", name: "ぼ" }])).toBeNull();
});

const names = ["001_あんこ.wav", "002_ほ\u3099ふ\u3099.wav", "003_あんこ_ぼぶ.wav", "004_拍手.wav",
  "005_あんこ.wav", "006_拍手.wav"];
async function setup(page: Page) {
  await mocks(page);
  await page.addInitScript(() => Object.assign(window, {
    showSaveFilePicker: async () => ({ name: "production.json", createWritable: async () => ({
      write: async (text: string) => sessionStorage.setItem("project", text), close: async () => {},
    }) }),
  }));
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, X-Tachie-Picker" };
  await page.route("http://127.0.0.1:8766/**", route => route.fulfill({ headers, json:
    route.request().url().endsWith("/health") ? { ready: true, picker: "mac-local" } :
      { status: "selected", paths: names.map(name => "/tmp/" + name) } }));
  await page.route("**/api/wav", route => route.fulfill({ json: {
    samples: 8000, sample_rate: 8000, duration_seconds: 1, source_identity: "1:2:3:4:5",
  } }));
  await page.route("**/api/wav-playback", route => route.fulfill({ status: 400, json: {} }));
  await page.goto("/");
  for (const [name, path] of [["あんこ", aPath], ["ぼぶ", bPath]]) {
    await createGroup(page, name);
    await loadPsd(page, path);
    await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  }
  const groups = (await catalog(page)).groups;
  await page.getByRole("navigation").getByText("セリフ").click();
  return groups.map((g: { id: string }) => g.id);
}

async function save(page: Page) {
  await page.evaluate(() => sessionStorage.removeItem("project"));
  await page.getByRole("button", { name: "制作JSONを保存" }).click();
  await page.waitForFunction(() => !!sessionStorage.getItem("project"));
  return page.evaluate(() => JSON.parse(sessionStorage.getItem("project")!));
}

test("one Finder batch imports unique speakers once, and pins survive reorder, rename and reload", async ({ page }) => {
  const [a, b] = await setup(page);
  const speakers = page.getByRole("combobox", { name: /^話者:/ });
  await page.locator(".picker-choose:visible").click();
  await expect(speakers).toHaveCount(6);
  await expect(page.locator("[data-production-character]")).toHaveCount(2);
  const auto = await save(page);
  expect(auto.wavs.map((w: any) => w.speakerId)).toEqual([a, b, null, null, a, null]);
  expect(auto.wavs.every((w: any) => !w.speakerManual)).toBe(true);
  expect(auto.wavs.map((w: any) => w.wavPath)).toEqual(names.map(name => "/tmp/" + name));
  await speakers.first().selectOption(b);
  await speakers.nth(1).selectOption("");
  await page.getByRole("button", { name: /^キャラなしに固定:/ }).last().click();
  await page.getByRole("navigation").getByText("設定").click();
  const rename = page.getByRole("textbox", { name: "キャラ名: " + a });
  await rename.fill("拍手");
  await rename.press("Tab");
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.getByRole("button", { name: /^WAVを上へ:/ }).nth(1).click();
  const saved = await save(page);
  expect(saved.wavs.map((w: any) => [w.speakerId, w.speakerManual])).toEqual([
    [null, true], [b, true], [null, false], [null, false], [a, false], [null, true],
  ]);
  await page.reload();
  await page.getByRole("navigation").getByText("セリフ").click();
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#production-project-input").setInputFiles({
    name: "project.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)),
  });
  await expect(speakers).toHaveCount(6);
  expect((await save(page)).wavs).toEqual(saved.wavs);
  await page.getByRole("button", { name: /未割り当ての話者を判定/ }).click();
  const updated = await save(page);
  expect(updated.wavs.map((w: any) => w.speakerId)).toEqual([null, b, b, a, a, null]);
});

test("unavailable PSD leaves just its matching rows unassigned and allows a later retry", async ({ page }) => {
  const [a,b] = await setup(page);
  await page.route("**/api/psd", route => route.abort(), { times: 1 });
  await page.locator(".picker-choose:visible").click();
  await expect(page.getByRole("alert")).toContainText("あんこ");
  expect((await save(page)).wavs.map((w: any) => w.speakerId)).toEqual([null,b,null,null,null,null]);
  await page.getByRole("button", { name: /未割り当ての話者を判定/ }).click();
  expect((await save(page)).wavs.map((w: any) => w.speakerId)).toEqual([a,b,null,null,a,null]);
});

test("dropping multiple WAVs assigns only unique matches", async ({ page }) => {
  const [a, b] = await setup(page);
  await expect(page.locator(".picker-choose:visible")).toBeEnabled();
  await page.evaluate(files => {
    const dataTransfer = new DataTransfer();
    for (const name of files) dataTransfer.items.add(new File(["audio"], name));
    document.body.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  }, names);
  await expect(page.locator(".speaker-mode.automatic")).toHaveCount(3);
  expect((await save(page)).wavs.map((w: any) => w.speakerId)).toEqual([a, b, null, null, a, null]);
});

test("new expressions join the cast without replacing existing selections", async ({ page }) => {
  const [, b] = await setup(page);
  await page.locator(".picker-choose:visible").click();
  const presets = page.getByRole("combobox", { name: new RegExp("^初期プリセット: " + b) });
  await expect(presets).toHaveCount(6);
  const original = await presets.first().inputValue();
  const prior = await save(page);
  await page.getByRole("navigation").getByText("キャラクター").click();
  const card = page.locator("[data-preset-id]").first();
  await card.locator(".actions summary").click();
  await card.getByRole("button", { name: "複製" }).click();
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveValue(/コピー/);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let checks = 0;
  await page.route("**/api/psd", async route => {
    checks++;
    await gate;
    await route.fallback();
  });
  await page.getByRole("navigation").getByText("セリフ").click();
  await expect.poll(() => checks).toBe(1);
  await page.getByRole("navigation").getByText("設定").click();
  const title = page.getByLabel("制作プロジェクト名");
  await title.fill("");
  await title.pressSequentially("newtitle");
  await page.getByRole("navigation").getByText("セリフ").click();
  release();
  await expect(presets.first().locator("option")).toHaveCount(2);
  expect(checks).toBe(1);
  await expect(title).toHaveValue("newtitle");
  await expect(presets.first()).toHaveValue(original);
  const [added] = await presets.nth(1).selectOption({ index: 1 });
  const saved = await save(page);
  expect(saved.characters[1].profile.collection.defaultId).toBe(original);
  expect(saved.characters[1].animations[1].presetId).toBe(added);
  await page.getByRole("navigation").getByText("キャラクター").click();
  await page.getByRole("navigation").getByText("セリフ").click();
  await expect(presets.nth(1)).toHaveValue(added);
  await expect(presets.first().locator("option")).toHaveCount(2);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#production-project-input").setInputFiles({
    name: "prior.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(prior)),
  });
  await expect(presets.nth(1)).toHaveValue(original);
  await expect(presets.first().locator("option")).toHaveCount(2);
});

test("WAV grips move rows in both directions without losing identity or animation", async ({ page }) => {
  await setup(page);
  await page.locator(".picker-choose:visible").click();
  const rows = page.locator("[data-production-wav-id]");
  await expect(rows).toHaveCount(6);
  const before = await save(page);
  // Keep both endpoints visible before the drag, including on short viewports.
  await page.locator(".matrix").evaluate(el => el.scrollIntoView({block: "center"}));
  await rows.first().locator(".wav-grip").dragTo(rows.nth(2), { targetPosition: { x: 50, y: 48 } });
  await expect(rows.nth(2)).toContainText(names[0]);
  const after = await save(page);
  expect(after.wavs).toEqual([before.wavs[1], before.wavs[2], before.wavs[0], ...before.wavs.slice(3)]);
  expect(after.selectedWavId).toBe(before.selectedWavId);
  expect(after.characters).toEqual(before.characters);
  await rows.nth(2).locator(".wav-grip").dragTo(rows.first(), { targetPosition: { x: 50, y: 5 } });
  await expect(rows.first()).toContainText(names[0]);
  expect((await save(page)).wavs).toEqual(before.wavs);
});
