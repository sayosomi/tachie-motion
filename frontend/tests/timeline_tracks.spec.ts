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
path.with_suffix(".drt").write_bytes(make_drt(path))
path.with_suffix(".otio").write_text(json.dumps(make_otio(path)))
`;

for (const ext of ["otio", "drt"]) {
  test(ext + " filters audio and maps speakers before sorting, with retry and v5 restore", async ({ page }) => {
    const dir = await mkdtemp(join(tmpdir(), "timeline-tracks-"));
    try {
      execFileSync("python", ["-c", fixtures, dir], { cwd: "../tests" });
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
