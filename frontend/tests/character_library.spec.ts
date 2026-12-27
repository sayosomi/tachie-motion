import { expect, test, type Page } from "@playwright/test";
import { aPath, bPath, catalog, createGroup, key, loadPsd, mocks, response, selectGroup } from "./characterGroupFixtures";

async function openLibrary(page: Page, value: unknown) {
  const input = page.locator("#character-profile-file");
  await expect(input).toBeEnabled();
  await input.setInputFiles({ name: "all.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) });
}

async function configure(page: Page) {
  await mocks(page);
  await page.addInitScript(() => {
    const writes: string[] = [];
    Object.assign(window, { writes, showSaveFilePicker: async () => ({
      name: "characters.json", createWritable: async () => ({
        write: async (text: string) => writes.push(text), close: async () => {},
      }),
    }) });
  });
  await page.goto("/");
  for (const [name, path] of [["あんこ", aPath], ["ぼぶ", bPath]]) {
    await createGroup(page, name);
    await loadPsd(page, path);
    await page.getByRole("button", { name: "＋ 作成" }).click();
    await page.locator("#preset-name").fill(name + "笑顔");
    await page.locator("#preset-name").press("Tab");
    await page.getByRole("button", { name: "← 一覧へ" }).click();
  }
  await createGroup(page, "準備中");
  await selectGroup(page, "ぼぶ");
  await expect(page.locator("[data-preset-id]")).toHaveCount(2);
  await page.locator(".character-profile-actions summary").click();
  await page.getByRole("button", { name: "全キャラを保存" }).click();
  await expect(page.locator(".character-profile-actions")).toContainText("3人分");
  const writes = await page.evaluate(() => (window as Window & { writes: string[] }).writes);
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toMatch(/nameDrafts|data:image|preview/);
  return JSON.parse(writes[0]);
}

test("one library restores every group, order, selection and stable IDs in another browser", async ({ page, browser }) => {
  const file = await configure(page);
  const original = await catalog(page);
  expect(file.characters.map((c: any) => c.id)).toEqual(original.groups.map((c: any) => c.id));
  expect(file.characters[2].profile).toBeNull();
  const other = await browser.newPage({ baseURL: "http://127.0.0.1:8765" });
  try {
    await mocks(other);
    await other.goto("/");
    await openLibrary(other, file);
    await expect(other.getByRole("button", { name: "ぼぶ", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(other.getByText("ぼぶ笑顔", { exact: true })).toBeVisible();
    const saved = await catalog(other);
    expect(saved.selectedId).toBe(original.selectedId);
    expect(saved.groups).toEqual(original.groups.map((g: any) => g.draft ?
      { ...g, draft: { ...g.draft, nameDrafts: {} } } : g));
    await other.reload();
    await selectGroup(other, "あんこ");
    await expect(other.getByText("あんこ笑顔", { exact: true })).toBeVisible();
    await other.getByRole("button", { name: "セリフ", exact: true }).click();
    await expect(other.locator("#production-character-input")).toHaveCount(0);
    await other.getByLabel("登録済みキャラ").selectOption(saved.groups[1].id);
    await other.getByRole("button", { name: "選択したキャラを追加" }).click();
    await expect(other.locator("[data-production-character]")).toHaveAttribute("data-production-character", saved.groups[1].id);
    await other.getByRole("button", { name: "全員を追加" }).click();
    await expect(other.locator("[data-production-character]")).toHaveCount(2);
    await expect(other.getByRole("button", { name: "全員を追加" })).toBeDisabled();
  } finally { await other.close(); }
});

test("bad second PSD prevents partial replacement and partial production addition", async ({ page }) => {
  const file = await configure(page);
  file.characters[0].name = "差し替え";
  const before = await catalog(page);
  await page.route("**/api/psd", route => {
    const path = route.request().postDataJSON().path;
    return route.fulfill({ json: path === bPath ? { ...response(path), fingerprint: "99:99" } : response(path) });
  });
  await openLibrary(page, file);
  await expect(page.getByRole("alert")).toContainText("ぼぶ");
  expect(await catalog(page)).toEqual(before);
  await page.getByRole("button", { name: "セリフ", exact: true }).click();
  await page.getByRole("button", { name: "全員を追加" }).click();
  await expect(page.getByRole("alert")).toContainText("ぼぶ");
  await expect(page.locator("[data-production-character]")).toHaveCount(0);
});

test("replacing the same selected ID refreshes the editor and rejects invalid or individual files", async ({ page }) => {
  const file = await configure(page);
  const before = await catalog(page);
  for (const invalid of [file.characters[0].profile,
    { ...file, characters: [file.characters[1], file.characters[1]] },
    { ...file, selectedId: "unknown" }]) {
    await openLibrary(page, invalid);
    await expect(page.locator(".character-profile-actions [role=alert]")).toBeVisible();
    expect(await catalog(page)).toEqual(before);
  }
  file.characters[1].profile.collection.items[1].name = "復元後";
  page.once("dialog", d => d.dismiss());
  await openLibrary(page, file);
  await expect(page.locator("#character-profile-file")).toBeEnabled();
  expect(await catalog(page)).toEqual(before);
  page.once("dialog", d => d.accept());
  await openLibrary(page, file);
  await expect(page.getByText("復元後", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("復元後", { exact: true })).toBeVisible();
  expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k)!).selectedId, key)).toBe(before.selectedId);
});

test("initial save registers the unnamed PSD once and reuses its ID after reload", async ({ page }) => {
  await mocks(page);
  await page.addInitScript(() => Object.assign(window, {
    showSaveFilePicker: async () => ({ name: "first.json", createWritable: async () => ({
      write: async (text: string) => sessionStorage.setItem("saved", text), close: async () => {},
    }) }),
  }));
  await page.goto("/");
  await loadPsd(page, aPath);
  const save = async () => {
    await expect(page.locator("[data-preset-id]")).toHaveCount(1);
    await page.locator(".character-profile-actions summary").click();
    await page.getByRole("button", { name: "全キャラを保存" }).click();
    await expect(page.locator(".profile-status")).toContainText("JSONを保存しました");
    return page.evaluate(() => JSON.parse(sessionStorage.getItem("saved")!).characters[0]);
  };
  const entry = await save();
  expect((await catalog(page)).selectedId).toBe(entry.id);
  await page.reload();
  expect(await save()).toEqual(entry);
  await page.getByRole("button", { name: "セリフ", exact: true }).click();
  await expect(page.getByLabel("登録済みキャラ")).toHaveValue(entry.id);
});

test("valid shuffled visibility rows retain PSD order across import, save and production", async ({ page }) => {
  const file = await configure(page);
  const profile = file.characters[0].profile;
  for (const item of profile.collection.items) item.base.reverse();
  page.once("dialog", d => d.accept());
  await openLibrary(page, file);
  await expect(page.locator(".profile-status")).toContainText("全キャラ設定を読み込みました");
  await page.locator(".character-profile-actions summary").click();
  await page.getByRole("button", { name: "全キャラを保存" }).click();
  await expect(page.locator(".profile-status")).toContainText("JSONを保存しました");
  const saved = await page.evaluate(() => JSON.parse((window as any).writes.at(-1)));
  const restored = saved.characters[0].profile;
  expect(restored.source).toEqual(profile.source);
  expect(restored.collection.items[0].base).toEqual(profile.collection.items[0].base.reverse());
  page.once("dialog", d => d.accept());
  await openLibrary(page, saved);
  await expect(page.locator(".profile-status")).toContainText("全キャラ設定を読み込みました");
  await page.getByRole("button", { name: "セリフ", exact: true }).click();
  await page.getByRole("button", { name: "全員を追加" }).click();
  await expect(page.locator("[data-production-character]")).toHaveCount(2);
});

async function openSpeakerRows(page: Page) {
  await page.route("**/api/wav", route => route.fulfill({ json: {
    samples: 8000, sample_rate: 8000, duration_seconds: 1, source_identity: "1:2:3:4:5",
  } }));
  await page.route("**/api/wav-playback", route => route.fulfill({ status: 400, json: {} }));
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.locator("#production-wav-path-advanced summary").click();
  for (const name of ["one", "two"]) {
    await page.locator("#production-wav-path").fill("/tmp/" + name + ".wav");
    await page.getByRole("button", { name: "WAVを登録", exact: true }).click();
    await expect(page.getByRole("button", { name: "WAVを登録", exact: true })).toBeDisabled();
    await expect(page.locator("#production-wav-path")).toHaveValue("");
  }
  return page.getByRole("combobox", { name: /^話者:/ });
}

test("speaker assignment adds only the chosen library character and preserves unassigned rows", async ({ page }) => {
  const { characters } = await configure(page);
  const speakers = await openSpeakerRows(page);
  await expect(speakers.first().locator("option")).toHaveText(["キャラなし", "あんこ", "ぼぶ"]);
  await expect(page.locator("[data-production-character]")).toHaveCount(0);
  await speakers.first().selectOption({ label: "ぼぶ" });
  await expect(speakers.first()).toHaveValue(characters[1].id);
  await expect(speakers.last()).toHaveValue("");
  await expect(page.locator("[data-production-character]")).toHaveCount(1);
  await expect(speakers.last().locator("option")).toHaveText(["キャラなし", "ぼぶ", "あんこ"]);
  await page.getByRole("button", { name: "制作JSONを保存" }).click();
  await expect(page.getByText("複数キャラ制作プロジェクトを保存しました", { exact: false })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse((window as any).writes.at(-1)));
  expect(saved.characters[0].animations.map((a: any) => a.wavId)).toEqual(saved.wavs.map((w: any) => w.id));
  expect(saved.wavs.map((w: any) => [w.speakerId, w.speakerManual])).toEqual([[characters[1].id,true],[null,false]]);
  await page.route("**/api/psd", route => route.fulfill({ status: 400, json: {} }));
  await speakers.first().selectOption({ label: "あんこ" });
  await expect(page.getByRole("alert")).toContainText("元PSD");
  await expect(speakers.first()).toHaveValue(characters[1].id);
  await expect(page.locator("[data-production-character]")).toHaveCount(1);
});

test("a first PSD opened without a character name is available as a speaker without saving JSON", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  await loadPsd(page, aPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  const speakers = await openSpeakerRows(page);
  await speakers.first().selectOption({ label: "立ち絵" });
  const first = (await catalog(page)).groups[0];
  await expect(speakers.first()).toHaveValue(first.id);
  await page.getByRole("navigation").getByText("キャラクター").click();
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  await page.getByRole("navigation").getByText("セリフ").click();
  await expect(speakers.first().locator("option")).toHaveText(["キャラなし", "立ち絵"]);
  await expect(speakers.first()).toHaveValue(first.id);
});

test("first PSD recovery finishes before the production tab offers its speaker", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  await loadPsd(page, aPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/psd", async route => {
    await hold;
    await route.fallback();
  }, { times: 1 });
  await page.reload();
  await expect(page.getByText("前回の編集を確認中…")).toBeVisible();
  await expect(page.getByRole("navigation").getByText("セリフ")).toBeDisabled();
  release();
  const speakers = await openSpeakerRows(page);
  await expect(speakers.first().locator("option")).toHaveText(["キャラなし", "立ち絵"]);
});

test("catalog write failure allows returning to the unsaved production", async ({ page }) => {
  await mocks(page);
  await page.goto("/");
  const speakers = await openSpeakerRows(page);
  await page.getByRole("navigation").getByText("キャラクター").click();
  await loadPsd(page, aPath);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  await page.evaluate(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException("full", "QuotaExceededError");
      return write.call(this, name, value);
    };
  }, key);
  page.once("dialog", d => d.accept());
  await page.getByRole("navigation").getByText("セリフ").click();
  await expect(speakers).toHaveCount(2);
  await expect(page.getByRole("button", { name: "制作JSONを保存" })).toBeEnabled();
  expect(await catalog(page)).toBeNull();
});
