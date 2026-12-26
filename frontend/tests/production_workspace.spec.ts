import { registerForProduction } from "./libraryFixtures";
import { expect, test, type Page } from "@playwright/test";

const psdLayers = [
  { path: "0", name: "顔", kind: "group", visible: true, effective_visible: true, bbox: [0, 0, 64, 64] },
  { path: "0/0", name: "口", kind: "pixel", visible: true, effective_visible: true, bbox: [0, 0, 32, 32] },
];
const wavPath = "/tmp/音声 e\u0301.wav";
const firstPsd = "/tmp/あんこ.psd";
const secondPsd = "/tmp/ぼぶ.psd";
const identity = "1:2:3:4:5";

function profile(path: string, prefix: string) {
  return {
    format: "tachie-motion-character-profile", version: 2,
    source: { path, fingerprint: "1000:2000", layerPaths: ["0", "0/0"] },
    collection: {
      defaultId: prefix + "-normal",
      motionGroups: { mouth: [] },
      items: [
        { id: prefix + "-normal", name: "通常", blinkEnabled: false,
          base: psdLayers.map(({ path, visible }) => ({ path, visible })) },
        { id: prefix + "-happy", name: "笑顔", blinkEnabled: false,
          base: psdLayers.map(({ path, visible }) => ({ path, visible })) },
      ],
    },
  };
}

type Probe = { picks?: number; saved: string[]; mode: "ok" | "fail" | "cancel"; aborts: number };
type Mock = { identity: string; missingPsd: string | null; psdFingerprint: string };

async function setup(page: Page): Promise<Mock> {
  const state: Mock = { identity, missingPsd: null, psdFingerprint: "1000:2000" };
  await page.addInitScript(() => {
    const probe: Probe = { saved: [], mode: "ok", aborts: 0 };
    (window as Window & { __productionProbe: Probe }).__productionProbe = probe;
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true,
      value: async () => {
        probe.picks = (probe.picks ?? 0) + 1;
        if (probe.mode === "cancel") throw new DOMException("cancelled", "AbortError");
        return { name: "production.json", createWritable: async () => ({
          write: async (text: string) => {
            if (probe.mode === "fail") throw new Error("synthetic write failure");
            probe.saved.push(text);
          },
          close: async () => {},
          abort: async () => { probe.aborts++; },
        }) };
      },
    });
  });
  await page.route("**/api/health", (route) => route.fulfill({
    json: { ok: true, default_output_dir: "/tmp/output" },
  }));
  await page.route("**/api/psd", (route) => {
    const path = (route.request().postDataJSON() as { path: string }).path;
    if (path === state.missingPsd || ![firstPsd, secondPsd].includes(path)) {
      return route.fulfill({ status: 400, json: { detail: "PSDが見つかりません" } });
    }
    return route.fulfill({ json: {
      fingerprint: state.psdFingerprint, layers: psdLayers,
      width: 64, height: 64,
    } });
  });
  await page.route("**/api/wav", (route) => route.fulfill({ json: {
    samples: 48000, sample_rate: 48000, duration_seconds: 1,
    source_identity: state.identity,
  } }));
  return state;
}

async function start(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "セリフ", exact: true }).click();
  await expect(page.getByRole("heading", { name: "セリフ" })).toBeVisible();
}

async function addCharacter(page: Page, path: string, prefix: string, name: string) {
  await registerForProduction(page, prefix, name, profile(path, prefix));
  await expect(page.locator("[data-production-character]")).toHaveCount(prefix === "a" ? 1 : 2);
}

async function addWav(page: Page, path = wavPath) {
  await page.locator("#production-wav-path-advanced").evaluate((element) => {
    (element as HTMLDetailsElement).open = true;
  });
  await page.locator("#production-wav-path").fill(path);
  await page.getByRole("button", { name: "WAVを登録", exact: true }).click();
  await expect(page.getByText("WAVを登録しました。")).toBeVisible();
}

async function save(page: Page): Promise<any> {
  await page.getByRole("button", { name: "制作JSONを保存" }).click();
  await expect(page.getByRole("status").filter({ hasText: "複数キャラ制作プロジェクトを保存しました" }))
    .toBeVisible();
  return page.evaluate(() => JSON.parse(
    (window as Window & { __productionProbe: Probe }).__productionProbe.saved.at(-1)!));
}

async function load(page: Page, data: unknown) {
  await page.locator("#production-project-input").setInputFiles({
    name: "project.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
}

test("production UI saves and restores two characters with shared ordered WAVs and presets", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addCharacter(page, secondPsd, "b", "ぼぶ");
  await addWav(page);
  await addWav(page);
  await page.getByRole("navigation").getByText("設定").click();
  await page.getByRole("textbox", { name: "制作プロジェクト名" }).fill("作品");
  await page.getByRole("textbox", { name: "共通待機秒数" }).fill("1.25");
  await page.getByRole("combobox", { name: "制作FPS" }).selectOption("60");
  await page.getByRole("combobox", { name: "書き出し解像度" }).selectOption("quarter");
  await page.getByRole("textbox", { name: "冒頭の個別秒数" }).fill("0.5");
  await page.getByRole("textbox", { name: "冒頭の個別秒数" }).press("Tab");

  const ids = await page.locator("[data-production-wav-id]").evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-production-wav-id")!));
  const charIds = await page.locator("[data-production-character]").evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-production-character")!));

  await page.getByRole("combobox", { name: "冒頭プリセット: " + charIds[0] })
    .selectOption("a-happy");
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.getByRole("textbox", { name: "個別秒数: " + ids[0] }).fill("2.25");
  await page.getByRole("textbox", { name: "個別秒数: " + ids[0] }).press("Tab");
  await page.getByRole("combobox", { name: "話者: " + ids[0] }).selectOption(charIds[0]);
  await page.getByRole("group", { name: "演出を編集するキャラ" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "1 音声 e\u0301.wav" }).click();
  await page.getByRole("combobox", { name: "口パク: " + charIds[0] }).selectOption("open");
  await page.getByRole("combobox", { name: "話者: " + ids[0] }).selectOption(charIds[1]);
  await expect(page.getByRole("combobox", { name: "口パク: " + charIds[0] })).toBeDisabled();
  await page.getByRole("combobox", { name: "話者: " + ids[0] }).selectOption(charIds[0]);
  await expect(page.getByRole("combobox", { name: "口パク: " + charIds[0] })).toHaveValue("open");
  await page.locator("[data-production-wav-id]").first().getByRole("combobox", { name: "初期プリセット: " + charIds[1] }).selectOption("b-happy");
  await expect(page.locator("[data-production-character-id]")).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "口パク: " + charIds[1] })).toBeDisabled();
  await page.getByRole("group", { name: "演出を編集するキャラ" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "＋ 変更点" }).click();
  await page.getByRole("combobox", { name: "変更先: " + charIds[0] + ":24000" })
    .selectOption("a-happy");
  await page.getByRole("combobox", { name: "待機プリセット: " + charIds[0] })
    .selectOption("a-happy");
  await page.getByRole("checkbox", { name: "待機あり: " + ids[1] }).uncheck();
  await page.getByRole("button", { name: "WAVを上へ: 音声 e\u0301.wav" }).last().click();

  const snapshot = await save(page);
  expect(snapshot.version).toBe(5);
  expect(snapshot.fps).toBe(60);
  expect(snapshot.waitSeconds).toBe("1.25");
  expect(snapshot.exportResolution).toBe("quarter");
  expect(snapshot.openingWait).toEqual({ enabled: true, secondsOverride: "0.5" });
  expect(snapshot.naming.outputDir).toBeUndefined();
  expect(snapshot.naming.projectName).toBe("作品");
  expect(snapshot.wavs.map((item: { id: string }) => item.id)).toEqual([ids[1], ids[0]]);
  expect(snapshot.wavs[1].speakerId).toBe(charIds[0]);
  expect(snapshot.wavs[1].speakerManual).toBe(true);
  expect(snapshot.wavs[1].waitSecondsOverride).toBe("2.25");
  expect(snapshot.wavs[0].speakerId).toBeNull();
  expect(snapshot.wavs[0].waitAfter).toBe(false);
  expect(snapshot.characters[0].animations.find((item: { wavId: string }) =>
    item.wavId === ids[0]).presetChanges).toEqual([{ sample: 24000, presetId: "a-happy" }]);
  expect(snapshot.characters[0].openingWaitPresetId).toBe("a-happy");
  expect(snapshot.characters[0].animations.find((item: { wavId: string }) =>
    item.wavId === ids[0]).lipModeOverride).toBe("open");
  expect(snapshot.characters[0].waitOverrides).toEqual([
    { wavId: ids[0], presetId: "a-happy" },
  ]);

  await page.reload();
  await page.getByRole("button", { name: "セリフ", exact: true }).click();
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(0);
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await load(page, snapshot);
  await expect(page.getByRole("status").filter({ hasText: "複数キャラ制作プロジェクトを読み込みました" }))
    .toBeVisible();
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(2);
  await expect(page.locator("[data-production-character]")).toHaveCount(2);
  await page.getByRole("navigation").getByText("設定").click();
  await expect(page.getByRole("combobox", { name: "制作FPS" })).toHaveValue("60");
  await expect(page.getByRole("combobox", { name: "書き出し解像度" })).toHaveValue("quarter");
  const roundtrip = await save(page);
  expect(roundtrip.openingWait).toEqual(snapshot.openingWait);
  expect(roundtrip.wavs).toEqual(snapshot.wavs);
  expect(roundtrip.characters).toEqual(snapshot.characters);
  await expect(page.getByRole("navigation").getByRole("button")).toHaveText(["キャラクター", "セリフ", "設定"]);
  await expect(page.locator("[data-utterance-id]")).toHaveCount(0);
});

test("same-ID v5 restore replaces a previously edited character name without stale blur writes", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);

  const id = await page.locator("[data-production-character]").first()
    .getAttribute("data-production-character");
  expect(id).not.toBeNull();
  await page.getByRole("navigation").getByText("設定").click();
  const name = page.getByRole("textbox", { name: "キャラ名: " + id });
  const original = await save(page);
  expect(original.characters[0].name).toBe("あんこ");

  await name.fill("画面で編集済み");
  await name.press("Tab");
  await expect(name).toHaveValue("画面で編集済み");
  expect((await save(page)).characters[0].name).toBe("画面で編集済み");

  // This changes the same character ID in the already-mounted React tree.
  // Neither the committed name nor an uncommitted draft may survive the restore.
  await name.fill("復元前の未確定下書き");
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await load(page, original);
  await expect(page.getByRole("status")
    .filter({ hasText: "複数キャラ制作プロジェクトを読み込みました" })).toBeVisible();
  await expect(name).toHaveValue("あんこ");
  await name.focus();
  await name.press("Tab");
  await expect(name).toHaveValue("あんこ");
  const restored = await save(page);
  expect(restored.characters[0].id).toBe(id);
  expect(restored.characters[0].name).toBe("あんこ");
  expect(restored.characters).toEqual(original.characters);
});

test("invalid production character name reverts to the stored value and cannot leak into JSON", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addCharacter(page, secondPsd, "b", "ぼぶ");
  const original = await save(page);
  const id = original.characters[0].id;
  await page.getByRole("navigation").getByText("設定").click();
  const name = page.getByRole("textbox", { name: "キャラ名: " + id });

  await name.fill("    ");
  await name.press("Tab");
  await expect(page.getByRole("alert").filter({ hasText: "キャラクターのID・名前・設定が不正" }))
    .toBeVisible();
  await expect(name).toHaveValue("あんこ");
  expect((await save(page)).characters).toEqual(original.characters);

  // A duplicate name is also rejected, including after an unrelated re-render.
  await name.fill("ぼぶ");
  await name.press("Tab");
  await expect(page.getByRole("alert").filter({ hasText: "重複したキャラクター名" }))
    .toBeVisible();
  await expect(name).toHaveValue("あんこ");
  expect((await save(page)).characters).toEqual(original.characters);
});

test("production import with a missing PSD keeps previous state until repaired or canceled", async ({ page }) => {
  const state = await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  const saved = await save(page);
  await addWav(page);
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(2);

  state.missingPsd = firstPsd;
  await load(page, saved);
  await expect(page.locator(".project-repair")).toContainText("PSDが見つかりません");
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(2);
  state.missingPsd = null;
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await page.getByRole("button", { name: "再確認して読み込む" }).click();
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(1);
});

test("WAV modification requires explicit consent; rejected replacement preserves edits", async ({ page }) => {
  const state = await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  const original = await save(page);
  await addWav(page);
  state.identity = "1:2:7:4:5";
  await load(page, original);
  await expect(page.locator(".project-repair")).toContainText("保存時からWAVが変更");
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(2);
  await page.getByRole("button", { name: "読み込みを取り消す" }).click();
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(2);
  await load(page, original);
  await page.getByRole("checkbox", { name: "このWAVの変更を明示的に承認する" }).check();
  page.once("dialog", (dialog) => { void dialog.accept(); });
  await page.getByRole("button", { name: "再確認して読み込む" }).click();
  const updated = await save(page);
  expect(updated.wavs[0].wav.source_identity).toBe(state.identity);
});

test("v4 and malformed JSON do not overwrite a valid production project", async ({ page }) => {
  await setup(page);
  await start(page);
  await addWav(page);
  const before = await save(page);
  await load(page, { ...before, version: 4 });
  await expect(page.getByRole("alert")).toContainText("未対応");
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(1);
  const probe = page.evaluate(() => {
    const p = (window as Window & { __productionProbe: Probe }).__productionProbe;
    p.mode = "fail";
  });
  await probe;
  await page.getByRole("button", { name: "制作JSONを保存" }).click();
  await expect(page.getByRole("alert")).toContainText("synthetic write failure");
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(1);
  expect(await page.evaluate(() =>
    (window as Window & { __productionProbe: Probe }).__productionProbe.aborts)).toBe(1);
});

test("the selected WAV owns playback and the matrix edits each row independently", async ({ page }) => {
  await setup(page);
  const pcm = Buffer.alloc(44 + 96000);
  pcm.write("RIFF");
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(48000, 24);
  pcm.writeUInt32LE(96000, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(96000, 40);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let delay = false;
  await page.route("**/api/wav-playback", async route => {
    expect(route.request().postDataJSON().source_identity).toBe(identity);
    if (delay) await held;
    await route.fulfill({ body: pcm, contentType: "audio/wav" });
  });
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page, "/tmp/one.wav");
  await addWav(page, "/tmp/two.wav");
  const rows = page.locator("[data-production-wav-id]");
  await rows.first().getByRole("combobox", { name: /初期プリセット/ }).selectOption("a-happy");
  await expect(rows.last().getByRole("combobox", { name: /初期プリセット/ })).toHaveValue("a-normal");
  await rows.first().getByRole("button", { name: "1 one.wav" }).click();
  await expect(page.locator(".wav-waveform path")).toHaveCount(1);
  await page.evaluate(() => {
    const first = document.querySelector("audio")!;
    first.addEventListener("playing", () => first.loop = true);
    Object.assign(window, { first });
  });
  delay = true;
  await page.locator(".wav-waveform").scrollIntoViewIfNeeded();
  const wave = (await page.locator(".wav-waveform").boundingBox())!;
  await page.mouse.move(wave.x + wave.width * 0.05, wave.y + 5);
  await page.mouse.down();
  await expect(page.getByRole("button", { name: "取消", exact: true })).toBeVisible();
  await page.mouse.move(wave.x + wave.width * 0.6, wave.y + 5);
  await page.mouse.up();
  await expect(page.getByRole("slider", { name: "再生位置: one.wav" })).toHaveValue("0.6");
  await page.evaluate(() => {
    const audio = document.querySelector("audio")!;
    audio.addEventListener("seeked", () => { audio.dataset.seek = String(audio.currentTime); });
  });
  release();
  await page.waitForFunction(() => Number(document.querySelector("audio")!.dataset.seek) >= 0.58);
  await rows.last().getByRole("button", { name: "2 two.wav" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).first.paused)).toBe(true);
  await expect(page.getByRole("slider", { name: "再生位置: two.wav" })).toBeVisible();
  await page.evaluate(() => {
    const second = document.querySelector("audio")!;
    second.loop = true;
    Object.assign(window, { second });
  });
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("audio")!.currentTime > 0);
  await page.getByRole("button", { name: "キャラクター", exact: true }).click();
  await expect(page.locator("audio")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).second.paused)).toBe(true);
});

test("waveform failures leave timing editable and rejected waits revert to committed values", async ({ page }) => {
  await setup(page);
  await page.route("**/api/wav-playback", route => route.fulfill({
    status: 400, json: { detail: "WAVが登録時から変更されています。" },
  }));
  await start(page);
  await addWav(page);
  await expect(page.getByText("WAVが登録時から変更されています。")).toBeVisible();
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(page.getByText(/音声の再生に失敗/)).toBeVisible();
  await expect(page.locator(".wav-waveform")).toHaveCount(0);
  for (const name of [/^個別秒数:/, /^冒頭の個別秒数/]) {
    await page.getByRole("navigation").getByText(name.source.includes("個別秒数") && !name.source.includes("冒頭") ? "セリフ" : "設定").click();
    const input = page.getByRole("textbox", { name });
    await input.fill("1.25");
    await input.press("Tab");
    await input.fill("abc");
    await input.press("Tab");
    await expect(input).toHaveValue("1.25");
  }
  const result = await save(page);
  expect(result.openingWait.secondsOverride).toBe("1.25");
  expect(result.wavs[0].waitSecondsOverride).toBe("1.25");
});

test("moving focus to another row preserves the wait committed by blur", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page, "/tmp/one.wav");
  await addWav(page, "/tmp/two.wav");
  const rows = page.locator("[data-production-wav-id]");
  await rows.last().getByRole("textbox", { name: /個別秒数/ }).fill("1.25");
  await rows.first().getByRole("combobox", { name: /初期プリセット/ }).focus();
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  const project = await save(page);
  expect(project.selectedWavId).toBe(project.wavs[0].id);
  expect(project.wavs[1].waitSecondsOverride).toBe("1.25");
});

test("a new mouth binding from another tab preserves a pending wait edit", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  const wait = page.getByRole("textbox", { name: /^個別秒数:/ });
  await wait.fill("1.25");
  await page.evaluate(() => {
    const key = "tachie-motion.character-drafts.v1";
    const catalog = JSON.parse(localStorage.getItem(key)!);
    const collection = catalog.groups[0].draft.collection;
    collection.motionGroups.mouth = ["0"];
    collection.items.push({ ...collection.items[0], id: "open", name: "開口", openMouth: {
      closed: [{ path: "0/0", visible: false }], opened: [{ path: "0/0", visible: true }],
    } });
    localStorage.setItem(key, JSON.stringify(catalog));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  await expect(page.getByRole("combobox", { name: /^初期プリセット:/ }).locator("option")).toHaveCount(3);
  await expect(wait).toBeFocused();
  const saved = await save(page);
  expect(saved.wavs[0].waitSecondsOverride).toBe("1.25");
  expect(saved.characters[0].profile.collection.motionGroups.mouth).toEqual(["0"]);
});

test("production exports current WAV order to a separately selected directory", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  const before = await save(page);
  let submitted;
  await page.route("**/api/production/export", route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ json: { otio: "/tmp/new/project.otio", movies: 1, waits: 1, rendered: 0, reused: 2 } });
  });
  await page.getByRole("navigation").getByText("設定").click();
  await page.locator("#production-output-advanced summary").click();
  await page.locator("#production-output").fill("/tmp");
  await page.getByRole("button", { name: "全員分を書き出す" }).click();
  await expect(page.locator(".production-export [role=status]")).toContainText("/tmp/new/project.otio");
  expect(submitted).toEqual({ project: { ...before, outputDir: "/tmp" }, output_dir: "/tmp", progress_id: expect.any(String), character_id: null, reuse: true });
  await expect(page.locator(".production-export [role=status]")).toContainText("OTIOのみ更新");
  await page.getByLabel("書き出すキャラ").selectOption("a");
  await page.getByLabel("変更分だけ生成").uncheck();
  await page.getByRole("button", { name: "あんこを書き出す" }).click();
  await expect.poll(() => submitted).toEqual({ project: { ...before, outputDir: "/tmp" }, output_dir: "/tmp", progress_id: expect.any(String), character_id: "a", reuse: false });
  expect(await save(page)).toEqual({ ...before, outputDir: "/tmp" });
});

test("production shows live progress until publication completes", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/production/export", async route => {
    await gate;
    await route.fulfill({ json: { otio: "/tmp/project/project.otio", rendered: 1, reused: 2 } });
  });
  await page.route("**/api/export-progress/*", route => route.fulfill({ json: {
    percent: 56, stage: "2/3　あんこ · WAV 1/1　映像", frames: 15, frame_total: 30,
  } }));
  await page.getByRole("navigation").getByText("設定").click();
  await page.locator("#production-output-advanced summary").click();
  await page.locator("#production-output").fill("/tmp");
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.getByRole("button", { name: "全員分を書き出す" }).click();
  try {
    await expect(page.getByRole("progressbar")).toHaveAttribute("value", "56");
    await expect(page.locator(".production-progress")).toContainText("15 / 30 フレーム");
  } finally { release(); }
  await expect(page.locator(".production-export [role=status]")).toContainText("100%");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("production shortcut writes the current folder and resets its file handle on import", async ({ page }) => {
  await setup(page);
  await start(page);
  const probe = () => page.evaluate(() => (window as Window & { __productionProbe: Probe }).__productionProbe);
  await page.getByRole("navigation").getByText("設定").click();
  await page.locator("#production-output-advanced summary").click();
  const folder = page.locator("#production-output");
  await folder.fill("/tmp/映像 A");
  await page.keyboard.press("Meta+s");
  await expect.poll(async () => (await probe()).saved.length).toBe(1);
  const first = JSON.parse((await probe()).saved[0]);
  expect(first.outputDir).toBe("/tmp/映像 A");
  await folder.fill("/tmp/B");
  await page.keyboard.press("Control+s");
  await expect.poll(async () => (await probe()).saved.length).toBe(2);
  expect((await probe()).picks).toBe(1);
  expect(JSON.parse((await probe()).saved[1]).outputDir).toBe("/tmp/B");
  await load(page, { ...first, outputDir: "relative" });
  await expect(page.getByText(/書き出し先にはフォルダの絶対パス/)).toBeVisible();
  await expect(folder).toHaveValue("/tmp/B");
  page.on("dialog", dialog => dialog.accept());
  await load(page, first);
  await expect(folder).toHaveValue("/tmp/映像 A");
  await page.keyboard.press("Meta+s");
  await expect.poll(async () => (await probe()).picks).toBe(2);
  delete first.outputDir;
  await load(page, first);
  await expect(folder).toHaveValue("");
  await page.getByRole("button", { name: "キャラクター", exact: true }).click();
  await page.keyboard.press("Control+s");
  expect((await probe()).saved).toHaveLength(3);
});

test("shortcut commits focused production inputs and refuses invalid drafts", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  await save(page);
  await page.getByRole("navigation").getByText("設定").click();
  const saved = () => page.evaluate(() => (window as Window & { __productionProbe: Probe }).__productionProbe.saved);
  let count = 1;
  for (const [name, value] of [[/^キャラ名:/, "更新"], [/^個別秒数:/, "1.25"], [/^冒頭の個別秒数/, "2"]] as const) {
    await page.getByRole("navigation").getByText(name.source.includes("個別秒数") && !name.source.includes("冒頭") ? "セリフ" : "設定").click();
    const input = page.getByRole("textbox", { name });
    await input.fill(value);
    await input.press("Meta+s");
    await expect.poll(async () => (await saved()).length).toBe(++count);
  }
  const result = JSON.parse((await saved()).at(-1)!);
  expect(result.characters[0].name).toBe("更新");
  expect(result.openingWait.secondsOverride).toBe("2");
  expect(result.wavs[0].waitSecondsOverride).toBe("1.25");
  await page.getByRole("navigation").getByText("セリフ").click();
  const bad = page.getByRole("textbox", { name: /^個別秒数:/ });
  await bad.fill("abc");
  await bad.press("Control+s");
  await expect(page.getByText("入力に誤りがあるため保存しませんでした。")).toBeVisible();
  expect(await saved()).toHaveLength(count);
});

test("invalid project settings report rejected character removal", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  page.on("dialog", d => d.accept());
  await page.getByRole("navigation").getByText("設定").click();
  await page.getByLabel("共通待機秒数").fill("");
  await page.getByRole("button", { name: /^キャラ登録を削除:/ }).click();
  await expect(page.locator(".production-workspace > [role=alert]")).toBeVisible();
  await expect(page.locator("[data-production-character]")).toHaveCount(1);
});

test("invalid project settings report rejected WAV removal", async ({ page }) => {
  await setup(page);
  await start(page);
  await addWav(page);
  page.on("dialog", d => d.accept());
  await page.getByRole("navigation").getByText("設定").click();
  await page.getByLabel("共通待機秒数").fill("");
  await expect(page.locator(".production-workspace > [role=alert]")).toHaveCount(0);
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.getByRole("button", { name: /^WAV登録を削除:/ }).click();
  await expect(page.locator(".production-workspace > [role=alert]")).toBeVisible();
  await expect(page.locator("[data-production-wav-id]")).toHaveCount(1);
});
