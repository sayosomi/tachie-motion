import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { load } from "./productionFixtures";

test("linked OTIO opens once, validates sources, updates and unlinks", async ({ page }) => {
  test.setTimeout(90000);
  const dir = await realpath(await mkdtemp(join(tmpdir(), "tachie-link-")));
  try {
    const project = JSON.parse(execFileSync("python", ["-c", `
import json, sys
from pathlib import Path
sys.path.insert(0, '../tests')
from test_production_export import fixture
print(json.dumps(dict(fixture(Path(sys.argv[1])), outputDir=sys.argv[1])))
`, dir], { encoding: "utf8" }));
    await page.goto("/");
    await page.getByRole("button", { name: "設定", exact: true }).click();
    page.on("dialog", d => d.accept());
    await load(page, project);
    await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
    await page.getByLabel(/Resolve連携用に作成/).check();
    const response = page.waitForResponse("**/api/production/export");
    await page.getByRole("button", { name: "全員分を書き出す" }).click();
    const result = await (await response).json();
    expect(result.rendered, result.detail).toBe(10);
    const url = "/#" + new URLSearchParams({ resolve: result.otio, revision: result.revision });
    await page.goto("about:blank");
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "セリフ TachieCheck" })).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    const update = page.getByRole("button", { name: "Resolve用のMOVを更新" });
    const saved = page.waitForResponse("**/api/production/export");
    await update.click();
    expect((await (await saved).json()).reused).toBe(10);
    await expect(page.getByText(/更新・再リンク/)).toBeVisible();
    await load(page, project);
    await expect(update).toHaveCount(0);
    const refused = await page.request.post("/api/production/resolve", {
      data: { path: result.otio, revision: "wrong" },
    });
    expect(refused.status()).toBe(400);

    // A failed initial open releases the editor. Retrying must ask before
    // replacing anything the user has edited in the meantime.
    await page.goto("about:blank");
    await page.route("**/api/wav", route => route.fulfill({
      status: 400, json: { detail: "missing wav" },
    }), { times: 1 });
    await page.goto(url);
    await page.getByRole("button", { name: "設定", exact: true }).click();
    const retry = page.getByRole("button", { name: "再確認して読み込む" });
    await expect(retry).toBeVisible();
    page.removeAllListeners("dialog");
    page.once("dialog", d => d.dismiss());
    await retry.click();
    await expect(page.getByText(/読み込みをキャンセルしました/)).toBeVisible();
    await expect(update).toHaveCount(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
