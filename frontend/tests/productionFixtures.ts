import { registerForProduction } from "./libraryFixtures";
import { expect, type Page } from "@playwright/test";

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

export { setup, start, addCharacter, addWav, save, load, firstPsd, secondPsd, identity, wavPath, type Probe };
