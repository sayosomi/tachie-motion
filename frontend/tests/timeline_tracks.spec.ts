import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, start, addCharacter, save, load, firstPsd, secondPsd } from "./productionFixtures";

// Use the same real ZIP and OTIO structures as the backend tests.
const fixtures = `
from pathlib import Path
import wave, json, sys
from test_timeline_tracks import make_drt, make_otio
path = Path(sys.argv[1]) / "あんこ.wav"
with wave.open(str(path), "wb") as out:
    out.setparams((1, 2, 48000, 0, "NONE", ""))
    out.writeframes(bytes(96000))
path.with_suffix(".drt").write_bytes(make_drt(path, int(sys.argv[2])))
path.with_suffix(".otio").write_text(json.dumps(make_otio(path, int(sys.argv[2]))))
`;

for (const ext of ["otio", "drt"]) {
  test(ext + " filters audio and maps speakers before sorting, with retry and v5 restore", async ({ page }) => {
    const dir = await mkdtemp(join(tmpdir(), "timeline-tracks-"));
    try {
      execFileSync("python", ["-c", fixtures, dir, "18"], { cwd: "../tests" });
      const state = await setup(page);
      await page.unroute("**/api/wav");
      await start(page);
      await addCharacter(page, firstPsd, "a", "あんこ");
      await addCharacter(page, secondPsd, "b", "ぼぶ");
      // Keep B in the library only. Choosing a speaker should add it to the cast.
      await page.getByRole("navigation").getByText("設定").click();
      page.once("dialog", d => d.accept());
      await page.getByLabel("キャラ登録を削除: b").click();
      await page.getByRole("navigation").getByText("セリフ").click();

      await page.getByLabel("Resolveタイムライン").setInputFiles(join(dir, "あんこ." + ext));
      const dialog = page.getByRole("dialog");
      const next = dialog.getByText("取り込み内容を確認");
      const check = (n: number) => dialog.getByRole("checkbox", { name: new RegExp("^A" + n) });
      const speaker = (n: number) => dialog.getByLabel("A" + n + "の話者");
      await expect(check(4)).toBeDisabled();
      await expect(check(2)).toHaveAccessibleName(/BGM/);
      const all = dialog.getByLabel("すべて選択");
      await all.uncheck();
      await expect(next).toBeDisabled();
      await all.check();
      await expect(check(4)).not.toBeChecked();
      await next.click();
      await expect(dialog.getByRole("alert")).toContainText("WAVだけ");
      for (const n of [1,2,3]) await check(n).uncheck();
      await expect(next).toBeDisabled();
      await expect(speaker(2)).toBeDisabled();
      await check(1).check();
      await check(3).check();
      await speaker(1).selectOption({ label:"ぼぶ" });
      state.missingPsd = secondPsd;
      await next.click();
      await expect(dialog.getByRole("alert")).toContainText("ぼぶ");
      state.missingPsd = null;
      await next.click();
      const rows = dialog.locator("tbody tr");
      await expect(rows.nth(0)).toContainText("あんこ");
      await expect(rows.nth(0).locator("td").nth(3)).toHaveText("あんこ");
      await expect(rows.nth(1)).toContainText("ぼぶ");
      await dialog.getByText("トラック選択に戻る").click();
      await expect(check(2)).not.toBeChecked();
      await expect(speaker(1)).toHaveValue("id:b");
      await speaker(3).selectOption("none");
      await next.click();
      await expect(rows.nth(0)).toContainText("キャラなし");
      await dialog.getByText("セリフに取り込む").click();
      const project = await save(page);
      expect(project.characters.map((c: any) => c.id)).toEqual(["a","b"]);
      expect(project.wavs.map((w: any) => [w.speakerId, w.speakerManual])).toEqual([[null,true],["b",true]]);
      expect(project.openingWait.secondsOverride).toBe("0.1");
      expect(project.wavs[0].waitSecondsOverride).toBe("0.1");
      expect(project.wavs[0]).not.toHaveProperty("track");
      page.once("dialog", d => d.accept());
      await load(page, project);
      await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
      expect(await save(page)).toEqual(project);
    } finally { await rm(dir, {recursive:true, force:true}); }
  });
}

for (const ext of ["otio", "drt"]) {
  test(ext + " keeps overlapping speech locked across edits and project restore", async ({page}) => {
    const dir = await mkdtemp(join(tmpdir(), "timeline-overlap-"));
    try {
      execFileSync("python", ["-c", fixtures, dir, "5"], { cwd: "../tests" });
      await setup(page);
      await page.unroute("**/api/wav");
      await start(page);
      await addCharacter(page, firstPsd, "a", "あんこ");
      await addCharacter(page, secondPsd, "b", "ぼぶ");
      await page.getByLabel("Resolveタイムライン").setInputFiles(join(dir, "あんこ." + ext));
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("checkbox", {name:/BGM/}).uncheck();
      await dialog.getByText("取り込み内容を確認").click();
      await expect(dialog.getByRole("alert")).toContainText("同じ話者「あんこ」");
      await dialog.getByLabel("A1の話者").selectOption("id:b");
      await dialog.getByText("取り込み内容を確認").click();
      await expect(dialog.getByText("同時発話")).toHaveCount(2);
      await dialog.getByText("セリフに取り込む").click();
      const view = page.getByLabel("話者別タイムライン");
      await expect(view.locator(".timeline-lane button")).toHaveCount(2);
      await view.getByRole("button", {name:/0.167 – 0.567/}).click();
      const rows = page.locator("[data-production-wav-id]");
      await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
      await expect(page.getByLabel("WAVの並べ替え")).toHaveCount(0);
      await expect(page.getByLabel("待機あり:", {exact:false})).toHaveCount(0);
      await rows.nth(1).getByLabel(/^話者:/).selectOption("a");
      await expect(page.getByRole("alert").filter({hasText:"同じ話者"})).toBeVisible();
      await expect(rows.nth(1).getByLabel(/^話者:/)).toHaveValue("b");
      await rows.nth(1).getByLabel(/^初期プリセット: b/).selectOption("b-happy");
      const project = await save(page);
      expect(project.wavs.map((w: any) => [w.timelineStart, w.speakerId, w.sourceRange.duration]))
        .toEqual([[3,"a",12],[5,"b",12]]);
      expect(project.characters[1].animations[1].presetId).toBe("b-happy");
      page.once("dialog", d => d.accept());
      await load(page, project);
      await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
      expect(await save(page)).toEqual(project);
      await page.getByRole("navigation").getByText("設定").click();
      await expect(page.getByLabel("制作FPS")).toBeDisabled();
      await expect(page.getByLabel("冒頭の個別秒数")).toBeDisabled();
      await page.getByRole("navigation").getByText("セリフ").click();
      page.once("dialog", d => d.accept());
      await page.getByText("セリフをクリアして通常モードに戻る").click();
      await expect(view).toHaveCount(0);
      await expect(page.getByRole("heading", {name:"WAVを追加"})).toBeVisible();
    } finally { await rm(dir, {recursive:true, force:true}); }
  });
}
