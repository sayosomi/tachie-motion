import { expect, test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog, createGroup, loadPsd } from "./characterGroupFixtures";
import { parseCharacterProfile, validateCharacterProfileOpenTargets } from "../src/characterProfile";
import { parsePresetDraft } from "../src/presetDraftStorage";
import { setPngMotion, suggestMotion } from "../src/pngMotion";
import { pngPresets } from "../src/pngPresets";
import { resolveEffectiveLipMode, type NextProjectFile } from "../src/multiProjectFile";
import type { Layer } from "../src/LayerTree";

test("numbered PNGs sort numerically, including full-width digits, and invalid references fail closed", () => {
  const layers: Layer[] = ["歩く1", "歩く１０", "歩く２", "別1"].map((name, i) => ({
    path: String(i), name, visible: i === 0, kind: "pixel", bbox: [0, 0, 16, 16], effective_visible: i === 0,
  }));
  const poses = pngPresets(layers);
  const motion = suggestMotion("loop", poses.items[0], layers);
  expect(motion.paths).toEqual(["0", "2", "1"]);
  const collection = setPngMotion(poses, poses.items[0].id, motion);
  const source = { path: "/fixtures/poses", fingerprint: "1:2", layerPaths: ["0", "1", "2", "3"] };
  const profile = { format: "tachie-motion-character-profile", version: 2, source, collection };
  const valid = parseCharacterProfile(JSON.stringify(profile));
  expect(() => validateCharacterProfileOpenTargets(valid, layers, false)).toThrow(/PNG/);
  expect(() => validateCharacterProfileOpenTargets(valid, layers, true)).not.toThrow();
  for (const invalid of [
    { paths: ["0"] }, { paths: ["0", "0"] }, { paths: ["1", "0"] }, { paths: ["0", "4"] },
    { kind: "talk" }, { intervalMs: 0 }, { intervalMs: 60001 }, { intervalMs: 10.5 }, { extra: true },
  ]) {
    Object.assign(collection.items[0], { pngMotion: { ...motion, ...invalid } });
    expect(() => parseCharacterProfile(JSON.stringify(profile))).toThrow(/PNG/);
    expect(() => parsePresetDraft(JSON.stringify({
      version: 2, path: source.path, fingerprint: source.fingerprint, nameDrafts: {}, collection,
    }))).toThrow(/PNG/);
  }
});

test("fixed background remains visible when suggesting a sequence for a layered preset", () => {
  const layers: Layer[] = ["00影", "歩く1", "歩く2", "歩く3"].map((name, i) => ({
    path: String(i), name, visible: i === 0, kind: "pixel", bbox: [0, 0, 16, 16], effective_visible: i === 0,
  }));
  const poses = pngPresets(layers);
  const preset = poses.items[1];
  preset.base[0].visible = true;
  for (const name of ["歩く1", "歩行中"]) {
    for (const kind of ["loop", "talk"] as const) {
      const motion = suggestMotion(kind, { ...preset, name }, layers);
      expect(motion.paths).toEqual(kind === "loop" ? ["1", "2", "3"] : ["1", "2"]);
      const item = setPngMotion(poses, preset.id, motion).items[1];
      expect(item.base.filter(s => s.visible).map(s => s.path)).toEqual(["0", "1"]);
    }
  }
});

test("edit and play a loop, restore a rhythmic talk preset and use it without LAB", async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), "motion-"));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const names = ["座る1", "座る2", "歩く1", "歩く2", "歩く3", "飾り"];
  try {
    await page.goto("/");
    for (const [i, name] of names.entries()) {
      const pixels = await page.evaluate(i => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "rgb(" + (i * 40) + ",0,0)";
        ctx.fillRect(0, 0, i === 5 ? 4 : 24, 24);
        return canvas.toDataURL().split(",")[1];
      }, i);
      await writeFile(join(folder, name + ".png"), Buffer.from(pixels, "base64"));
    }
    await createGroup(page, "リズム");
    await loadPsd(page, folder);
    await page.getByAltText("歩く1 のサムネイル").click();
    await page.getByRole("checkbox", { name: /飾り/ }).check();
    await button("ループ").click();
    const frames = page.locator(".png-frames select option:checked");
    await expect(frames).toHaveText(["歩く1", "歩く2", "歩く3"]);
    await expect(page.getByRole("checkbox", { name: /歩く/ })).toHaveCount(0);
    await button("3枚目を上へ").click();
    await expect(frames).toHaveText(["歩く1", "歩く3", "歩く2"]);
    await button("2枚目を外す").click();
    await page.getByLabel("ループに画像を追加").selectOption({ label: "歩く3" });
    await expect(frames).toHaveText(["歩く1", "歩く2", "歩く3"]);
    const ms = page.getByLabel("切り替え間隔（ms）");
    await ms.fill("0");
    await expect(ms).toHaveAttribute("aria-invalid", "true");
    await ms.fill("120");
    await button("ループ再生").click();
    const pixels = await page.locator(".preset-image-viewport img").evaluate((el: HTMLImageElement) =>
      new Promise<number[][]>((resolve, reject) => {
        const seen: number[][] = [];
        const ctx = document.createElement("canvas").getContext("2d")!;
        function sample() {
          ctx.drawImage(el, 0, 0);
          const pair = [1, 10].map(x => ctx.getImageData(x, 1, 1, 1).data[0]);
          if (pair[1] !== seen.at(-1)?.[1]) seen.push(pair);
          if (seen.length === 4) {
            el.removeEventListener("load", sample);
            resolve(seen);
          }
        }
        if (el.complete && el.naturalWidth) sample();
        el.addEventListener("load", sample);
        setTimeout(() => reject(Error(JSON.stringify(seen))), 5000);
      }));
    expect(pixels.map(p => p[0])).toEqual([200,200,200,200]);
    expect([80,120,160,80,120,160].join(",")).toContain(pixels.map(p => p[1]).join(","));
    await button("停止").click();
    await button("← 一覧へ").click();
    await page.getByAltText("座る1 のサムネイル").click();
    await button("おしゃべり").click();
    await expect(frames).toHaveText(["座る1", "座る2"]);
    await ms.fill("180");
    await page.reload();
    await expect(ms).toHaveValue("180");
    await button("発話中の動きを再生").click();
    await expect(page.locator(".png-player small")).toContainText("座る2");
    await button("停止").click();
    await expect(page.locator(".png-player small")).toContainText("座る1");
    const saved = (await catalog(page)).groups[0].draft.collection.items;
    expect(saved[0].pngMotion).toEqual({ kind: "talk", paths: ["0", "1"], intervalMs: 180 });
    expect(saved[2].pngMotion).toEqual({ kind: "loop", paths: ["2", "3", "4"], intervalMs: 120 });
    expect(saved[2].base.filter((s: any) => s.visible).map((s: any) => s.path)).toEqual(["2", "5"]);
    await page.evaluate(() => {
      Object.defineProperty(window, "showSaveFilePicker", { value: async () => ({
        name: "motion.json", createWritable: async () => ({
          write: async (text: string) => sessionStorage.setItem("motion-project", text),
          close: async () => {},
        }),
      }) });
    });
    await page.route("**/api/wav", route => route.fulfill({
      json: { samples: 8000, sample_rate: 8000, duration_seconds: 1, source_identity: "1:2:3:4:5" },
    }));
    await button("セリフ").click();
    await button("全員を追加").click();
    await expect(page.locator("[data-production-character]")).toHaveCount(1);
    await page.locator("#production-wav-path-advanced summary").click();
    await page.locator("#production-wav-path").fill(join(folder, "リズム.wav"));
    await button("WAVを登録").click();
    const lip = page.getByRole("combobox", { name: /^口パク:/ });
    await expect(lip).toHaveValue("auto");
    await expect(lip.locator("option")).toHaveText(["自動（おしゃべり）", "なし"]);
    await button("制作JSONを保存").click();
    await expect(page.getByText(/制作プロジェクトを保存しました/)).toBeVisible();
    const project: NextProjectFile = await page.evaluate(() => JSON.parse(sessionStorage.getItem("motion-project")!));
    const actor = project.characters[0];
    const wavId = project.wavs[0].id;
    expect(resolveEffectiveLipMode(project, actor.id, wavId, true)).toBe("talk");
    actor.animations[0].presetId = saved[2].id;
    expect(resolveEffectiveLipMode(project, actor.id, wavId, true)).toBe("none");
    actor.animations[0].presetChanges.push({ sample: 4000, presetId: saved[0].id });
    expect(resolveEffectiveLipMode(project, actor.id, wavId, false)).toBe("talk");
    await lip.selectOption("none");
    await expect(lip).toHaveValue("none");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
