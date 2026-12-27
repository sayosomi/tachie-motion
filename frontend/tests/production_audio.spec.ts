import { expect, test, type Page } from "@playwright/test";

async function start(page: Page) {
  await page.route("**/api/wav", route => route.fulfill({
    json: { samples: 16000, sample_rate: 8000, duration_seconds: 2, source_identity: "1:2:3:4:5" },
  }));
  await page.route("**/api/wav-playback", route => route.fulfill({
    body: waveformTestWav(1000), contentType: "audio/wav",
  }));
  await page.goto("/");
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.locator("#production-wav-path-advanced summary").click();
}

async function add(page: Page, filename: string) {
  await page.locator("#production-wav-path").fill("/tmp/" + filename + ".wav");
  await page.getByRole("button", { name: "WAVを登録", exact: true }).click();
  await expect(page.getByRole("slider", { name: "再生位置: " + filename + ".wav" })).toBeVisible();
}

function waveformTestWav(amplitude: number): Buffer {
  const samples = 16000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    const sample = i < samples / 2 ? 0 :
      Math.round(amplitude * Math.sin(i * Math.PI / 20));
    wav.writeInt16LE(sample, 44 + i * 2);
  }
  return wav;
}

test("waveform decodes one WAV at a time and cancels queued stale generations", async ({ page }) => {
  await page.addInitScript(() => {
    type WaveTrace = {
      created: number; closed: number; active: number; maxActive: number;
      rates: number[]; releases: Array<() => void>;
    };
    const trace: WaveTrace = {
      created: 0, closed: 0, active: 0, maxActive: 0, rates: [], releases: [],
    };
    (window as Window & { __waveformTrace?: WaveTrace }).__waveformTrace = trace;
    class DelayedAudioContext {
      sampleRate: number;
      constructor(options?: AudioContextOptions) {
        this.sampleRate = options?.sampleRate ?? 48000;
        trace.created++;
        trace.rates.push(this.sampleRate);
      }
      decodeAudioData(): Promise<AudioBuffer> {
        trace.active++;
        trace.maxActive = Math.max(trace.active, trace.maxActive);
        return new Promise<AudioBuffer>((resolve) => {
          trace.releases.push(() => {
            trace.active--;
            const channel = new Float32Array(1800).fill(0.5);
            resolve({
              length: channel.length, numberOfChannels: 1,
              getChannelData: () => channel,
            } as AudioBuffer);
          });
        });
      }
      close(): Promise<void> {
        trace.closed++;
        return Promise.resolve();
      }
    }
    Object.defineProperty(window, "AudioContext", {
      configurable: true, value: DelayedAudioContext,
    });
  });
  await start(page);
  await add(page, "one");
  await page.waitForFunction(() => (window as any).__waveformTrace.active === 1);
  const second = page.waitForResponse("**/api/wav-playback");
  await add(page, "two");
  await (await second).finished();
  await add(page, "three");
  await page.evaluate(() => (window as any).__waveformTrace.releases.shift()());
  await page.waitForFunction(() => (window as any).__waveformTrace.created === 2);
  await page.evaluate(() => (window as any).__waveformTrace.releases.shift()());
  await expect(page.locator(".wav-waveform")).toHaveAttribute("aria-label", "波形: three.wav");
  expect(await page.evaluate(() => (window as any).__waveformTrace)).toMatchObject({
    created: 2, closed: 2, maxActive: 1, rates: [8000, 8000],
  });
});

test("unavailable Web Audio decoder preserves native playback and seek", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "AudioContext", { value: undefined }));
  await start(page);
  await add(page, "silent");
  await expect(page.getByText("波形を表示できません。")).toBeVisible();
  await page.getByRole("slider").press("ArrowRight");
  await page.waitForFunction(() => document.querySelector("audio")!.currentTime > 0);
  await expect(page.getByRole("slider")).toBeEnabled();
});

test("large decoded PCM is refused before allocating a decoder", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "AudioContext", { value: class {
      constructor() { document.body.dataset.decoded = "yes"; }
    } });
  });
  await start(page);
  const audio = Buffer.alloc(44 + 7 * 1024 * 1024);
  waveformTestWav(0).copy(audio, 0, 0, 44);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.writeUInt32LE(8000, 28);
  audio.writeUInt16LE(1, 32);
  audio.writeUInt16LE(8, 34);
  audio.writeUInt32LE(audio.length - 44, 40);
  await page.route("**/api/wav-playback", route => route.fulfill({ body: audio, contentType: "audio/wav" }));
  await add(page, "large");
  await expect(page.getByText("波形を表示できません。")).toBeVisible();
  expect(await page.locator("body").getAttribute("data-decoded")).toBeNull();
});
