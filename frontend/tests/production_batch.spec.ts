import { expect, test } from "@playwright/test";
import { setup, start, addCharacter, addWav, save, load, firstPsd, secondPsd } from "./productionFixtures";
import { sortWavs } from "../src/productionBatch";

test("stable Japanese natural order keeps distinct IDs, paths and spelling", () => {
  const names = ["/A/音 10.wav", "/B/音 2.wav", "/A/音 2.wav", "/A/音 2.wav",
    "/A/ぼ.wav", "/B/ほ\u3099.wav"];
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: String(i), wavPath: names[i % 6], speakerId: null }));
  const asc = sortWavs(rows, [], "asc");
  expect(asc.filter(w => w.wavPath.includes("音")).slice(0, 3)).toEqual(rows.slice(1, 4));
  expect(asc.filter(w => !w.wavPath.includes("音"))).toEqual(rows.filter(w => !w.wavPath.includes("音")));
  expect(new Set(asc)).toEqual(new Set(rows));
  expect(sortWavs(rows, [], "desc").filter(w => w.wavPath.includes("音"))[0]).toBe(rows[0]);
});

test("sort, drag, range and toggle edit only requested fields and survive restore", async ({page}) => {
  await setup(page);
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  await addCharacter(page, secondPsd, "b", "ぼぶ");
  for (const n of [10, 3, 2, 1]) await addWav(page, "/tmp/声 " + n + ".wav");
  const rows = page.locator("[data-production-wav-id]");
  const row = (i: number) => rows.nth(i).locator("td:first-child button");
  const sort = page.getByLabel("WAVの並べ替え");
  const before = await save(page);
  const [ten, three, two, one] = before.wavs;
  await sort.selectOption("asc");
  await expect(row(1)).toHaveText("2 声 2.wav");
  await rows.nth(3).locator(".wav-grip").dragTo(rows.first(), { targetPosition: {x:50,y:4} });
  await expect(row(0)).toHaveText("1 声 10.wav");
  await sort.selectOption("desc");
  await expect(row(1)).toHaveText("2 声 3.wav");
  await row(0).click();
  await row(2).click({modifiers:["Shift"]});
  await row(1).click({modifiers:["Meta"]});
  await row(3).click({modifiers:["Meta"]});
  await expect(page.getByText("3件選択中")).toBeVisible();
  const open = page.getByRole("button",{name:"一括変更",exact:true});
  const apply = page.getByRole("button",{name:"3件に適用"});
  await open.click();
  await page.getByLabel("一括変更の項目").selectOption("speaker");
  await page.getByLabel("変更後の話者").selectOption({ label: "ぼぶ" });
  await apply.click();
  await sort.selectOption("cast");
  await open.click();
  await page.getByLabel("一括変更の項目").selectOption("preset");
  await page.getByLabel("対象キャラ").selectOption("a");
  await page.getByLabel("変更後の初期プリセット").selectOption("a-happy");
  await apply.click();
  await open.click();
  await page.getByLabel("一括変更の項目").selectOption("wait");
  await page.getByLabel("変更後の待機").selectOption("custom");
  await page.getByLabel("一括の秒数").fill("1.25");
  await apply.click();
  const after = await save(page);
  expect(after.wavs).toEqual([...[ten,two,one].map(w => ({...w,speakerId:"b",speakerManual:true,
    waitAfter:true,waitSecondsOverride:"1.25"})),three]);
  expect(after.openingWait).toEqual(before.openingWait);
  expect(after.characters[1]).toEqual(before.characters[1]);
  expect(after.characters[0].animations).toEqual(before.characters[0].animations.map((a:any) =>
    a.wavId === three.id ? a : {...a,presetId:"a-happy"}));
  await sort.selectOption("asc");
  page.once("dialog", d => d.accept());
  await load(page, after);
  await expect(row(0)).toHaveText("1 声 10.wav");
  await expect(open).toHaveCount(0);
  expect(await save(page)).toEqual(after);
});

test("Finder batch is atomic and only valid LABs allow bulk aiueo", async ({page}) => {
  await setup(page);
  const paths = Array.from({length: 36}, (_, i) => "/tmp/あんこ " + (36-i) + ".wav");
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, X-Tachie-Picker" };
  await page.route("http://127.0.0.1:8766/**", route => route.fulfill({ headers, json:
    route.request().url().endsWith("/health") ? {ready:true,picker:"mac-local"} : {status:"selected", paths} }));
  let fail = true;
  await page.route("**/api/wav", route => fail && route.request().postDataJSON().path === paths[7]
    ? route.fulfill({status:400,json:{detail:"不正なWAV"}}) : route.fallback());
  await page.route("**/api/wav-lab", route => route.fulfill({json:{
    status: route.request().postDataJSON().path === paths[1] ? "missing" : "valid",
  }}));
  await start(page);
  await addCharacter(page, firstPsd, "a", "あんこ");
  const pick = page.locator(".picker-choose:visible");
  await pick.click();
  await expect(page.getByText(/今回の追加は取り消しました/)).toBeVisible();
  const rows = page.locator("[data-production-wav-id]");
  await expect(rows).toHaveCount(0);
  fail = false;
  await pick.click();
  await expect(rows).toHaveCount(paths.length);
  await rows.first().locator("td:first-child button").click();
  await rows.nth(1).locator("td:first-child button").click({modifiers:["ControlOrMeta"]});
  await page.getByRole("button",{name:"一括変更",exact:true}).click();
  await page.getByLabel("一括変更の項目").selectOption("lip");
  await page.getByLabel("対象キャラ").selectOption("a");
  await page.getByLabel("変更後の口パク").selectOption("aiueo");
  await expect(page.getByText(/有効なLABを確認できません/)).toBeVisible();
  const apply = page.getByRole("button",{name:"2件に適用"});
  await expect(apply).toBeDisabled();
  await page.getByLabel("変更後の口パク").selectOption("open");
  await apply.click();
  const result = await save(page);
  expect(result.wavs.map((w:any) => w.wavPath)).toEqual(paths);
  expect(result.characters[0].animations.map((a:any) => a.lipModeOverride))
    .toEqual(paths.map((_, i) => i < 2 ? "open" : null));
});

test("cast order follows registration, keeps ties stable and leaves unassigned last", () => {
  const rows = [null,"z","a","z",null,"a"].map((speakerId, i) => ({speakerId, wavPath:String(i)}));
  expect(sortWavs(rows, [{id:"z"},{id:"a"}], "cast").map(w => w.wavPath))
    .toEqual(["1","3","2","5","0","4"]);
});
