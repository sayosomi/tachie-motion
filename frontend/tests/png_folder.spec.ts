import { expect, test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog, createGroup, loadPsd } from "./characterGroupFixtures";

test("PNG folder picker creates switchable presets and restores a layered pose", async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), "透過PNG-"));
  try {
    const headers = {
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Tachie-Picker",
    };
    const picks: unknown[] = [];
    await page.route("http://127.0.0.1:8766/**", route => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (request.method() === "GET") return route.fulfill({ headers, json: { picker: "mac-local", ready: true } });
      picks.push(request.postDataJSON());
      return route.fulfill({ headers, json: { status: "selected", path: folder + "/" } });
    });
    await page.goto("/");
    for (const [name, color] of [["座る", "red"], ["立つ", "blue"], ["飾り", "lime"]]) {
      const encoded = await page.evaluate(color => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, color === "lime" ? 8 : 24, 24);
        return canvas.toDataURL().split(",")[1];
      }, color);
      await writeFile(join(folder, name + ".png"), Buffer.from(encoded, "base64"));
    }
    await createGroup(page, "PNGキャラ");
    await page.getByRole("button", { name: "PNGフォルダを選ぶ" }).click();
    await expect(page.locator(".preset-card img")).toHaveCount(3);
    expect(picks).toEqual([{ kind: "png_folder" }]);
    const draft = (await catalog(page)).groups[0].draft;
    expect(draft.path).toBe(folder);
    expect(draft.collection.items.map((p: any) => p.name)).toEqual(["座る", "立つ", "飾り"]);
    for (const [i, preset] of draft.collection.items.entries()) {
      expect(preset.mouthMotionEnabled).toBe(false);
      expect(preset.blinkEnabled).toBe(false);
      expect(preset.base.filter((l: any) => l.visible)).toEqual([{ path: String(i), visible: true }]);
    }
    await page.getByAltText("立つ のサムネイル").click();
    await expect(page.getByText("可動レイヤー", { exact: true })).toHaveCount(0);
    await page.getByRole("checkbox", { name: /飾り/ }).check();
    await page.reload();
    await expect(page.getByRole("checkbox", { name: /飾り/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /立つ/ })).toBeChecked();
    const img = page.getByAltText("立つ のプレビュー");
    await expect(img).toBeVisible();
    expect(await img.evaluate(async (el: HTMLImageElement) => {
      await el.decode();
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.drawImage(el, 0, 0);
      return [4, 12, 28].map(x => [...ctx.getImageData(x, 4, 1, 1).data]);
    })).toEqual([[0, 255, 0, 255], [0, 0, 255, 255], [0, 0, 0, 0]]);
    await page.getByRole("button", { name: "← 一覧へ" }).click();
    await page.getByRole("button", { name: "＋ 作成" }).click();
    expect((await catalog(page)).groups[0].draft.collection.items.at(-1).mouthMotionEnabled).toBe(false);
    await page.getByRole("button", { name: "セリフ", exact: true }).click();
    await page.getByRole("button", { name: "全員を追加" }).click();
    await expect(page.locator("[data-production-character]")).toHaveCount(1);
    await page.route("**/api/wav", route => route.fulfill({
      json: { samples: 8000, sample_rate: 8000, duration_seconds: 1, source_identity: "1:2:3:4:5" },
    }));
    await page.locator("#production-wav-path-advanced summary").click();
    for (const name of ["最初", "次"]) {
      await page.locator("#production-wav-path").fill(join(folder, name + ".wav"));
      await page.getByRole("button", { name: "WAVを登録", exact: true }).click();
    }
    const rows = page.locator("[data-production-wav-id] td:first-child button");
    await rows.first().click();
    await rows.nth(1).click({ modifiers: ["Shift"] });
    await page.getByRole("button", { name: "一括変更", exact: true }).click();
    await expect(page.getByLabel("一括変更の項目").locator('option[value="lip"]')).toBeDisabled();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("manual empty folder input leaves the character unregistered", async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), "empty-"));
  try {
    await page.goto("/");
    await createGroup(page, "空");
    await loadPsd(page, folder);
    await expect(page.getByRole("alert")).toContainText("フォルダ直下にPNGがありません");
    expect((await catalog(page)).groups[0].draft).toBeNull();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
