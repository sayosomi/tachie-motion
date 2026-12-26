import { expect, test, type Page } from "@playwright/test";

const picker = "http://127.0.0.1:8766";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Tachie-Picker",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

async function setup(page: Page) {
  const calls: any[] = [];
  await page.route(picker + "/**", async route => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.url().endsWith("/health")) {
      return route.fulfill({ headers, json: { ready: true, picker: "mac-local" } });
    }
    const data = request.postDataJSON();
    calls.push(data);
    const paths = data.files ? data.files.map((file: File) => "/tmp/" + file.name) :
      ["/tmp/02.wav", "/tmp/01.wav"];
    return route.fulfill({ headers, json: { status: "selected", paths, path: paths[0] } });
  });
  await page.route("**/api/wav", route => route.request().postDataJSON().path.endsWith("bad.wav") ?
    route.fulfill({ status: 400, json: { detail: "invalid WAV" } }) :
    route.fulfill({ json: { samples: 16000, sample_rate: 16000, duration_seconds: 1,
      source_identity: "1:2:3:4:5" } }));
  await page.route("**/api/wav-playback", route => route.fulfill({ status: 400, json: {} }));
  await page.goto("/");
  return calls;
}

async function drop(page: Page, names: string[]) {
  await expect(page.locator(".picker-choose:visible")).toBeEnabled();
  await page.evaluate(list => {
    const dataTransfer = new DataTransfer();
    for (const name of list) dataTransfer.items.add(new File(["audio"], name, { lastModified: 123 }));
    for (const type of ["dragover", "drop"]) {
      const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      if (!event.defaultPrevented) throw new Error(type + " not captured");
    }
  }, names);
}

test("Finder accepts multiple WAVs and drop appends all in reported order without uploading", async ({ page }) => {
  const calls = await setup(page);
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.locator(".picker-choose:visible").click();
  const rows = page.locator("[data-production-wav-id]");
  await expect(rows).toHaveCount(2);
  expect(calls[0]).toMatchObject({ kind: "wav", multiple: true });
  await rows.first().getByRole("textbox", { name: /個別秒数/ }).fill("1.25");
  await drop(page, ["い.WAV", "あ.wav"]);
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText("1.25秒");
  await expect(rows).toContainText(["02.wav", "01.wav", "い.WAV", "あ.wav"]);
  expect(calls[1]).toEqual({ kind: "wav", files: [
    { name: "い.WAV", size: 5, modified: 123 }, { name: "あ.wav", size: 5, modified: 123 },
  ] });
  await drop(page, ["good.wav", "bad.wav"]);
  await expect(page.getByRole("alert")).toContainText("invalid WAV");
  await expect(rows).toHaveCount(4);
  await drop(page, ["wrong.psd"]);
  await expect(page.getByText(/WAVファイルだけ/)).toBeVisible();
  expect(calls).toHaveLength(3);
});

test("PSD drop only targets active character editor, one file at a time", async ({ page }) => {
  const calls = await setup(page);
  await page.route("**/api/psd", route => route.fulfill({ json: {
    fingerprint: "1000:2000", width: 64, height: 64,
    layers: [{ path: "0", name: "顔", kind: "pixel", visible: true, effective_visible: true, bbox: [0,0,64,64] }],
  } }));
  await page.getByRole("navigation").getByText("セリフ").click();
  await page.getByRole("navigation").getByText("キャラクター").click();
  await drop(page, ["a.psd", "b.psd"]);
  await expect(page.getByText(/1キャラにつき/)).toBeVisible();
  expect(calls).toHaveLength(0);
  await drop(page, ["立ち絵.psd"]);
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  await expect(page.locator("#preset-psd-path")).toHaveValue("/tmp/立ち絵.psd");
  expect(calls.map(call => call.kind)).toEqual(["psd"]);

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(picker + "/drop", async route => {
    await gate;
    await route.fulfill({ headers, json: { status: "selected", path: "/tmp/立ち絵.psd" } });
  });
  await drop(page, ["立ち絵.psd"]);
  await page.getByRole("button", { name: "＋ 作成" }).click();
  await expect(page.locator("#preset-name")).toBeVisible();
  release();
  await expect(page.getByRole("alert")).toContainText("PSDの選択中にプリセットが変更");
  await page.getByRole("button", { name: "← 一覧へ" }).click();
  await expect(page.locator("[data-preset-id]")).toHaveCount(2);
  await page.reload();
  await expect(page.locator("[data-preset-id]")).toHaveCount(2);
});
