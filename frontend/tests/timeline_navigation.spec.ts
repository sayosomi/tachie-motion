import { expect, test } from "@playwright/test";
import { addCharacter, addWav, firstPsd, load, save, secondPsd, setup, start } from "./productionFixtures";

import { clockLabel, overlaps, rulerTicks } from "../src/timelineScale";

test("overlap marks cover only shared frames, including a nested and a third voice", () => {
  expect(overlaps([
    {start:0, stop:30}, {start:3, stop:9}, {start:5, stop:12},
    {start:25, stop:34}, {start:30, stop:33}, {start:34, stop:40},
  ])).toEqual([{start:3, stop:12}, {start:25, stop:33}]);
  expect(clockLabel(1439,24,1)).toBe("01:00.0");
  expect(clockLabel(1,60,3)).toBe("00:00.017");
  expect(rulerTicks(1790, 60, 30, 350).ticks.map(t => t.label))
    .toEqual(["01:00.0", "01:00.5", "01:01.0", "01:01.5"]);
});

test("changing the selected speaker follows the clip to its new lane", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addWav(page);
  const project = await save(page);
  project.openingWait = { enabled:false, secondsOverride:null };
  project.wavs = Array.from({ length:9 }, (_, i) => ({
    ...project.wavs[0], id:String(i), speakerId:i === 8 ? "a" : null, speakerManual:true,
    timelineStart:0, sourceRange:{ start:0, duration:30, rate:30 },
    waitAfter:false, waitSecondsOverride:null,
  }));
  const character = project.characters[0];
  character.animations = project.wavs.map((w:any) => ({ ...character.animations[0], wavId:w.id }));
  project.selectedWavId = "8";
  page.once("dialog", d => d.accept());
  await load(page, project);
  const detail = page.getByLabel("タイムライン詳細");
  const clip = detail.getByRole("button", { name:/^9 /, pressed:true });
  await expect(clip).toBeInViewport();
  await page.getByLabel("話者: 8", { exact:true }).selectOption("");
  await expect(detail.locator(".timeline-lane").last().getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await detail.scrollIntoViewIfNeeded();
  await expect(clip).toBeInViewport();
});

test("2,000 clips: zoom, pan, selection in both directions and offscreen batch edits", async ({ page }) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addCharacter(page, secondPsd, "b", "ぼぶ");
  await addWav(page);
  const project = await save(page);
  project.openingWait = { enabled:false, secondsOverride:null };
  project.wavs = Array.from({ length:2000 }, (_, i) => ({
    ...project.wavs[0], id:String(i), speakerId:i%2 ? "b" : "a",
    timelineStart:i*27, sourceRange:{ start:0, duration:30, rate:30 },
    waitAfter:false, waitSecondsOverride:null,
  }));
  project.characters.forEach((c:any) => {
    c.animations = project.wavs.map((w:any) => ({ ...c.animations[0], wavId:w.id }));
  });
  project.selectedWavId = "0";
  page.once("dialog", d => d.accept());
  await load(page, project);
  const overview = page.getByLabel("話者別タイムライン");
  const mini = overview.getByRole("slider");
  const clips = overview.locator(".timeline-lane button");
  const rows = page.locator("[data-production-wav-id]");
  const detail = overview.getByLabel("タイムライン詳細");
  await expect(mini).toHaveAttribute("aria-valuetext", /00:00.*00:30/);
  expect(await rows.count()).toBeLessThan(60);
  expect(await clips.count()).toBeLessThan(80);
  await overview.getByRole("button", {name:"拡大", exact:true}).click();
  await expect(mini).toHaveAttribute("aria-valuetext", /00:00.*00:15/);
  await overview.getByRole("button", {name:"縮小", exact:true}).click();
  await expect(mini).toHaveAttribute("aria-valuetext", /00:00.*00:30/);
  await mini.press("End");
  const last = detail.getByRole("button",{name:/^2000 /});
  await expect(last).toBeInViewport();
  await last.click();
  const lastRow = page.locator('[data-production-wav-id="1999"]');
  await expect(lastRow).toHaveAttribute("aria-selected","true");
  await expect(lastRow).toBeInViewport();
  await page.locator(".matrix").evaluate(el => el.scrollTop = 0);
  const first = page.locator('[data-production-wav-id="0"] td:first-child button');
  await first.click({modifiers:["Shift"]});
  await expect(page.getByText("2000件選択中")).toBeVisible();
  await expect(clips.first()).toHaveAttribute("aria-pressed","true");
  await expect(clips.first()).toBeInViewport();
  await page.getByRole("button", {name:"一括変更",exact:true}).click();
  await page.getByLabel("一括変更の項目").selectOption("preset");
  await page.getByLabel("対象キャラ").selectOption("a");
  await page.getByLabel("変更後の初期プリセット").selectOption("a-happy");
  await page.getByRole("button",{name:"2000件に適用"}).click();
  const saved = await save(page);
  expect(saved.wavs).toEqual(project.wavs);
  expect(saved.characters[0].animations.every((a:any) => a.presetId === "a-happy")).toBeTruthy();
  await overview.getByRole("button",{name:"全体表示"}).click();
  await expect(mini).toHaveAttribute("aria-valuemax","0");
  await overview.getByRole("button",{name:"30秒",exact:true}).click();
  const box = (await mini.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(() => detail.evaluate(el => el.scrollLeft / (el.scrollWidth-el.clientWidth))).toBeCloseTo(.5, 1);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .75, box.y + box.height / 2, { steps:4 });
  await page.mouse.up();
  await expect.poll(() => detail.evaluate(el => el.scrollLeft / (el.scrollWidth-el.clientWidth))).toBeCloseTo(.75, 1);
  const oldWidth = await detail.evaluate(el => el.scrollWidth);
  await detail.dispatchEvent("wheel", { ctrlKey:true, deltaY:-100, clientX:500 });
  await expect.poll(() => detail.evaluate(el => el.scrollWidth)).toBeGreaterThan(oldWidth);
  await detail.evaluate(el => el.scrollLeft = el.scrollWidth);
  await expect(last).toBeInViewport();
  await page.setViewportSize({ width:390, height:800 });
  await detail.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("navigation").getByText("設定").click();
  project.selectedWavId = "1999";
  page.once("dialog", d => d.accept());
  await load(page, project);
  await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
  await page.getByRole("navigation").getByText("セリフ").click();
  await detail.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(lastRow).toHaveAttribute("aria-selected", "true");
});
