import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, start, addCharacter, addWav, save, load, firstPsd } from "./productionFixtures";

const time = (value: number) => ({ OTIO_SCHEMA: "RationalTime.1", value, rate: 24 });
const range = (start: number, duration: number) => ({
  OTIO_SCHEMA: "TimeRange.1", start_time: time(start), duration: time(duration),
});

async function attach(page: Page, path: string) {
  const clip = {
    OTIO_SCHEMA: "Clip.2", source_range: range(6, 15), active_media_reference_key: "main",
    media_references: { main: { OTIO_SCHEMA: "ExternalReference.1", target_url: path, available_range: range(0, 24) } },
  };
  const gap = { OTIO_SCHEMA: "Gap.1", source_range: range(0, 3) };
  const gain = (frames: object) => ({ ...clip, effects: [{ OTIO_SCHEMA: "Effect.1", metadata: {
    Resolve_OTIO: { "Effect Name": "Fairlight Clip Volume and Fades", Enabled: true,
      Parameters: [{ "Parameter ID": "volume", "Parameter Value": 6.5, "Key Frames": frames }] },
  } }] });
  const timeline = {
    OTIO_SCHEMA: "Timeline.1", global_start_time: time(86400),
    tracks: { OTIO_SCHEMA: "Stack.1", children: [
      { OTIO_SCHEMA: "Track.1", kind: "Audio", children: [gap, gain({}), gap, gain({0: 2})] },
    ] },
  };
  await page.getByLabel("Resolveタイムライン").setInputFiles({
    name: "test.otio", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(timeline)),
  });
  await page.getByRole("button", { name: "取り込み内容を確認" }).click();
}

test("real OTIO API, cancel, missing WAV, trimmed playback, repeat, v5 restore", async ({page}) => {
  const dir = await mkdtemp(join(tmpdir(), "test-timeline-"));
  try {
    const path = join(dir, "あんこ 1.wav");
    // The original is too large for waveform decoding, the selected range fits.
    const data = Buffer.alloc(48000 * 2 * 360 + 44);
    data.write("RIFF"); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8);
    data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
    data.writeUInt32LE(48000, 24); data.writeUInt32LE(96000, 28); data.writeUInt16LE(2, 32);
    data.writeUInt16LE(16, 34); data.write("data", 36); data.writeUInt32LE(data.length - 44, 40);
    await writeFile(path, data);
    await setup(page);
    await start(page);
    await addCharacter(page, firstPsd, "a", "あんこ");
    await addWav(page);
    const original = await save(page);
    await attach(page, join(dir,"missing.wav"));
    await expect(page.getByRole("alert").filter({hasText:"missing.wav"})).toBeVisible();
    await page.getByRole("dialog").getByText("キャンセル").click();
    await attach(page, path);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("24 fps");
    await expect(dialog).toContainText("0.250 – 0.875");
    await expect(dialog.locator("tbody tr").first()).toContainText("+6.5 dB");
    await expect(dialog.locator("tbody tr").last()).toContainText("対象外");
    await expect(dialog.getByRole("alert")).toContainText("1 件は 0 dB");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await save(page)).toEqual(original);
    await attach(page, path);
    const playback = page.waitForResponse(r => r.url().endsWith("/api/wav-playback") &&
      r.request().postDataJSON().source_range?.start === 6);
    await dialog.getByText("セリフを置き換える").click();
    await expect(page.locator("[data-production-wav-id]")).toHaveCount(2);
    expect((await playback).headers()["content-length"]).toBe("60044");
    await expect(page.getByLabel("波形: あんこ 1.wav")).toBeVisible();
    await page.getByRole("button",{ name:"＋ 変更点" }).click();
    const position = page.getByLabel("変更点位置: a:27000");
    await position.selectText();
    await position.pressSequentially("19200");
    await position.press("Enter");
    const edited = page.getByLabel("変更点位置: a:19200");
    await edited.fill("11999");
    await edited.blur();
    await expect(edited).toHaveValue("19200");
    const result = await save(page);
    expect(result.fps).toBe(24);
    expect(result.openingWait).toEqual({enabled:true, secondsOverride:"0.125"});
    expect(result.wavs[0]).toMatchObject({wavPath:path, speakerId:"a", clipVolumeDb:6.5, waitSecondsOverride:"0.125",
      sourceRange:{start:6,duration:15,rate:24}});
    expect(result.wavs[1].waitAfter).toBe(false);
    expect(result.wavs[1]).not.toHaveProperty("clipVolumeDb");
    expect(result.wavs[1]).not.toHaveProperty("volumeSkipped");
    expect(result.wavs[1].id).not.toEqual(result.wavs[0].id);
    expect(result.characters[0].animations[0].presetChanges[0].sample).toBe(19200);
    await page.unroute("**/api/wav");
    page.once("dialog", d => d.accept());
    await load(page, result);
    await expect(page.getByText("複数キャラ制作プロジェクトを読み込みました。")).toBeVisible();
    await expect(page.getByText(/クリップ音量 \+6\.5 dB/)).toBeVisible();
    expect(await save(page)).toEqual(result);
  } finally { await rm(dir, { recursive:true, force:true }); }
});

test("DRT picker sends binary, locks editing and releases on failure", async ({page}) => {
  await setup(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, "showOpenFilePicker", { value: async () =>
      [{ getFile: async () => new File(["invalid"], "test.DRT") }] });
  });
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/production/import-timeline?*", async route => {
    expect(route.request().headers()["content-type"]).toBe("application/octet-stream");
    await pending;
    await route.continue();
  });
  await start(page);
  const button = page.getByText("OTIO / DRTを読み込む");
  await button.click();
  await expect(page.getByText("制作JSONを保存")).toBeDisabled();
  resume();
  await expect(page.getByRole("alert").filter({hasText:"DRT"})).toBeVisible();
  await expect(button).toBeEnabled();
});
