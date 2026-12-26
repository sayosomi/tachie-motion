import { expect, test } from "@playwright/test";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmdoAAAAASUVORK5CYII=";
const origin = "http://127.0.0.1:8765";
const layers = [
  { path: "0", name: "face", kind: "group", visible: true, effective_visible: true, bbox: [0,0,64,64] },
  { path: "0/0", name: "mouth", kind: "pixel", visible: true, effective_visible: true, bbox: [2,2,8,8] },
];

test("Finder-first picker selects PSD without direct path typing", async ({ page }) => {
  const picked: Array<{ kind: string; initial_dir?: string }> = [];
  await page.route("http://127.0.0.1:8766/health", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "access-control-allow-origin": origin },
    body: JSON.stringify({ picker: "mac-local", ready: true }),
  }));
  await page.route("http://127.0.0.1:8766/pick", (route) => {
    if (route.request().method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: {
        "access-control-allow-origin": origin, "access-control-allow-methods": "POST",
        "access-control-allow-headers": "Content-Type, X-Tachie-Picker",
      } });
    }
    const { kind, initial_dir } = route.request().postDataJSON() as { kind: string; initial_dir?: string };
    picked.push(initial_dir ? { kind, initial_dir } : { kind });
    const path = { psd: "/Volumes/立ち絵素材/あんこもん だんもん.psd",
      wav: "/Volumes/合成音声/あんこもん だんもん.wav",
      output_dir: "/Users/testing/Movies" }[kind as "psd" | "wav" | "output_dir"];
    return route.fulfill({ status: 200, contentType: "application/json",
      headers: { "access-control-allow-origin": origin },
      body: JSON.stringify({ status: "selected", path }),
    });
  });
  const psdPaths: string[] = [];
  await page.route("**/api/psd", (route) => {
    psdPaths.push((route.request().postDataJSON() as { path: string }).path);
    return route.fulfill({ json: {
      width: 64, height: 64, fingerprint: "snap", preview: png, layers,
    } });
  });
  await page.route("**/api/preset-preview", (route) =>
    route.fulfill({ json: { preview: png } }));
  await page.route("**/api/wav", (route) => route.fulfill({ json: {
    samples: 1000, sample_rate: 1000, duration_seconds: 1,
  } }));
  await page.route("**/api/health", (route) =>
    route.fulfill({ json: { ok: true, default_output_dir: "/tmp" } }));

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Finderで選ぶ" })).toBeEnabled();
  await expect(page.locator("#preset-psd-path-advanced")).not.toHaveAttribute("open");
  await page.getByRole("button", { name: "Finderで選ぶ" }).click();
  await expect(page.getByText("キャンバス 64 × 64 px")).toBeVisible();
  expect(psdPaths).toEqual(["/Volumes/立ち絵素材/あんこもん だんもん.psd"]);

});

test("cancelled Finder picker keeps original PSD edit state", async ({ page }) => {
  await page.route("http://127.0.0.1:8766/health", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    headers: { "access-control-allow-origin": origin },
    body: JSON.stringify({ picker: "mac-local", ready: true }),
  }));
  await page.route("http://127.0.0.1:8766/pick", (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({
      status: 204, headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "Content-Type, X-Tachie-Picker",
      },
    });
    return route.fulfill({ status: 200, contentType: "application/json",
      headers: { "access-control-allow-origin": origin },
      body: JSON.stringify({ status: "cancelled" }),
    });
  });
  await page.route("**/api/psd", (route) => route.fulfill({ json: {
    width: 64, height: 64, fingerprint: "snap", preview: png, layers,
  } }));
  await page.route("**/api/preset-preview", (route) =>
    route.fulfill({ json: { preview: png } }));

  await page.goto("/");
  await page.locator("#preset-psd-path-advanced").evaluate(
    (el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#preset-psd-path").fill("/tmp/existing.psd");
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await expect(page.getByRole("button", { name: "詳細を編集" })).toBeVisible();
  await page.getByRole("button", { name: "詳細を編集" }).click();
  await page.getByRole("checkbox", { name: "mouth [0/0] 固定" }).uncheck();
  await expect(page.getByRole("checkbox", { name: "mouth [0/0] 固定" })).not.toBeChecked();
  await page.getByRole("button", { name: "← 一覧へ" }).click();
  const originalDraft = await page.evaluate(() =>
    localStorage.getItem("tachie-motion.preset-draft.v2"));
  await page.getByRole("button", { name: "Finderで選ぶ" }).click();
  await expect(page.getByRole("button", { name: "詳細を編集" })).toBeVisible();
  await expect(page.locator("#preset-psd-path")).toHaveValue("/tmp/existing.psd");
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem("tachie-motion.preset-draft.v2")))
    .toBe(originalDraft);
  await page.getByRole("button", { name: "詳細を編集" }).click();
  await expect(page.getByRole("checkbox", { name: "mouth [0/0] 固定" })).not.toBeChecked();
});

test("Finder-selected replacement PSD rejected by confirm leaves original edit and path", async ({ page }) => {
  await page.route("http://127.0.0.1:8766/health", route => route.fulfill({
    json: { picker: "mac-local", ready: true },
    headers: { "access-control-allow-origin": origin },
  }));
  await page.route("http://127.0.0.1:8766/pick", route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({
      status: 204, headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "Content-Type, X-Tachie-Picker",
      },
    });
    return route.fulfill({
      json: { status: "selected", path: "/Volumes/new-folder/other.psd" },
      headers: { "access-control-allow-origin": origin },
    });
  });
  const loaded: string[] = [];
  await page.route("**/api/psd", route => {
    loaded.push((route.request().postDataJSON() as { path: string }).path);
    return route.fulfill({ json: {
      width: 64, height: 64, fingerprint: "snapshot", preview: png, layers,
    } });
  });
  await page.route("**/api/preset-preview", route =>
    route.fulfill({ json: { preview: png } }));
  await page.goto("/");
  await page.locator("#preset-psd-path-advanced").evaluate(
    el => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#preset-psd-path").fill("/tmp/original.psd");
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await page.getByRole("button", { name: "詳細を編集" }).click();
  await page.getByRole("checkbox", { name: "mouth [0/0] 固定" }).uncheck();
  await page.getByRole("button", { name: "← 一覧へ" }).click();
  const draftBefore = await page.evaluate(() =>
    localStorage.getItem("tachie-motion.preset-draft.v2"));
  await Promise.all([
    page.waitForEvent("dialog").then((dialog) => dialog.dismiss()),
    page.getByRole("button", { name: "Finderで選ぶ" }).click(),
  ]);
  await expect(page.locator("#preset-psd-path")).toHaveValue("/tmp/original.psd");
  expect(loaded).toEqual(["/tmp/original.psd"]);
  expect(await page.evaluate(() => localStorage.getItem("tachie-motion.preset-draft.v2")))
    .toBe(draftBefore);
  expect(await page.evaluate(() => localStorage.getItem("tachie-motion.picker-dir.v1.psd")))
    .toBeNull();
  await page.getByRole("button", { name: "詳細を編集" }).click();
  await expect(page.getByRole("checkbox", { name: "mouth [0/0] 固定" })).not.toBeChecked();
  await page.getByRole("button", { name: "← 一覧へ" }).click();

  await Promise.all([
    page.waitForEvent("dialog").then((dialog) => dialog.accept()),
    page.getByRole("button", { name: "Finderで選ぶ" }).click(),
  ]);
  await expect(page.locator("#preset-psd-path")).toHaveValue("/Volumes/new-folder/other.psd");
  expect(loaded).toEqual(["/tmp/original.psd", "/Volumes/new-folder/other.psd"]);
  expect(await page.evaluate(() => localStorage.getItem("tachie-motion.picker-dir.v1.psd")))
    .toBe("/Volumes/new-folder");
});

test("plain Web launch cannot use Finder and retains advanced path fallback", async ({ page }) => {
  await page.route("http://127.0.0.1:8766/health", route => route.abort());
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Finderで選ぶ" })).toBeDisabled();
  await expect(page.getByText("Mac専用ランチャーで起動")).toBeVisible();
  await page.locator("#preset-psd-path-advanced").evaluate(
    el => { (el as HTMLDetailsElement).open = true; });
  await expect(page.locator("#preset-psd-path")).toBeEditable();
});

test("tailnet browser cannot access the macOS picker even if the local sidecar exists", async ({ page }) => {
  const remote = "https://example-node.my-tailnet.ts.net:8443";
  await page.route(remote + "/**", async route => {
    const forwarded = route.request().url().replace(remote, origin);
    const response = await route.fetch({
      url: forwarded, headers: { ...route.request().headers(), host: "127.0.0.1:8765" },
    });
    await route.fulfill({ response });
  });
  let healthRequests = 0;
  await page.route("http://127.0.0.1:8766/health", route => {
    healthRequests++;
    return route.fulfill({
      json: { picker: "mac-local", ready: true },
      headers: { "access-control-allow-origin": remote },
    });
  });
  await page.goto(remote + "/");
  await expect(page.getByRole("button", { name: "Finderで選ぶ" })).toBeDisabled();
  await expect(page.getByText("Mac本体のブラウザで利用")).toBeVisible();
  expect(healthRequests).toBe(0);
});

test("WAV and output pickers restore their independent locations on reload", async ({ page }) => {
  const requests: {kind: string; initial_dir?: string}[] = [];
  const headers = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "Content-Type, X-Tachie-Picker" };
  await page.route("http://127.0.0.1:8766/**", route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    if (route.request().url().endsWith("/health"))
      return route.fulfill({ headers, json: { ready: true, picker: "mac-local" } });
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({ headers, json: body.initial_dir ? { status: "cancelled" } :
      body.kind === "wav" ? { status: "selected", paths: ["/tmp/音声/A.wav", "/tmp/音声/B.wav"] }
        : { status: "selected", path: "/tmp/出力" } });
  });
  await page.route("**/api/wav", route => route.fulfill({ json: {
    samples: 8000, sample_rate: 8000, duration_seconds: 1, source_identity: "1:2:3:4:5",
  } }));
  await page.route("**/api/wav-playback", route => route.fulfill({ status: 400, json: {} }));
  for (let pass = 0; pass < 3; pass++) {
    await page.goto("/");
    for (const tab of ["セリフ", "設定"]) {
      await page.getByRole("navigation").getByText(tab).click();
      const button = page.locator(".picker-choose:visible");
      await button.click();
      await expect.poll(() => requests.length).toBe(pass * 2 + (tab === "セリフ" ? 1 : 2));
      await expect(button).toBeEnabled();
    }
  }
  expect(requests.slice(2).map(r => r.initial_dir)).toEqual(["/tmp/音声", "/tmp/出力", "/tmp/音声", "/tmp/出力"]);
});

test("open and save share a picker ID per JSON type, with separate histories", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      showOpenFilePicker: async ({ id }: { id: string }) => {
        sessionStorage.setItem("openID", id);
        throw new DOMException("cancelled", "AbortError");
      },
      showSaveFilePicker: async ({ id }: { id: string }) => {
        sessionStorage.setItem("saveID", id);
        throw new DOMException("cancelled", "AbortError");
      },
    });
  });
  await page.route("**/api/psd", route => route.fulfill({ json: {
    width: 64, height: 64, fingerprint: "1000:2000", preview: png, layers,
  } }));
  await page.route("**/api/preset-preview", route => route.fulfill({ json: { preview: png } }));
  await page.goto("/");
  await page.locator("#preset-psd-path-advanced summary").click();
  await page.locator("#preset-psd-path").fill("/tmp/A.psd");
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  await expect(page.locator("[data-preset-id]")).toHaveCount(1);
  for (const label of ["全キャラを読み込む", "全キャラを保存"]) {
    await page.locator(".character-profile-actions summary").click();
    await page.getByRole("button", { name: label }).click();
  }
  const ids = () => page.evaluate(() => [sessionStorage.openID, sessionStorage.saveID]);
  await expect.poll(ids).toEqual(["tachie-character-library", "tachie-character-library"]);
  await page.getByRole("navigation").getByText("設定").click();
  await page.getByRole("navigation").getByText("セリフ").click();
  await expect(page.getByLabel("登録済みキャラ").locator("option")).toContainText(["A"]);
  await page.getByRole("button", { name: "制作JSONを読み込む" }).click();
  await page.getByRole("button", { name: "制作JSONを保存" }).click();
  await expect.poll(ids).toEqual(["tachie-production-project", "tachie-production-project"]);
});
