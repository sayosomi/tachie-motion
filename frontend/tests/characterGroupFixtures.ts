import { expect, type Page } from "@playwright/test";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tmdoAAAAASUVORK5CYII=";
const key = "tachie-motion.character-drafts.v1";
const legacyKey = "tachie-motion.preset-draft.v2";
const aPath = "/tmp/キャラ A e\u0301/立ち絵.psd";
const bPath = "/tmp/キャラ B/立ち絵.psd";
const layersA = [
  { path: "0", name: "顔A", kind: "pixel", visible: true, effective_visible: true, bbox: [0,0,64,64] },
  { path: "1", name: "差分A", kind: "pixel", visible: false, effective_visible: false, bbox: [0,0,64,64] },
];
const layersB = [
  { path: "0", name: "顔B", kind: "pixel", visible: true, effective_visible: true, bbox: [0,0,64,64] },
];
function response(path: string) {
  return { width: 64, height: 64, fingerprint: path === aPath ? "1000:2000" : "3000:4000",
    preview: png, layers: path === aPath ? layersA : layersB };
}
async function mocks(page: Page) {
  await page.route("**/api/psd", (route) => {
    const { path, include_preview } = route.request().postDataJSON();
    const json = response(path);
    return route.fulfill({ json: include_preview === false ? { ...json, preview: undefined } : json });
  });
  await page.route("**/api/preset-preview", (route) => route.fulfill({ json: { preview: png } }));
}
async function loadPsd(page: Page, path: string) {
  await page.locator("#preset-psd-path-advanced").evaluate((el) => {
    (el as HTMLDetailsElement).open = true;
  });
  await page.locator("#preset-psd-path").fill(path);
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
}
async function createGroup(page: Page, name: string) {
  await page.getByRole("button", { name: "＋ キャラ追加", exact: true }).click();
  await page.getByRole("textbox", { name: "キャラ管理の名前" }).fill(name);
  await page.getByRole("button", { name: "確定", exact: true }).click();
  await expect(page.getByRole("group", { name: "編集するキャラ" })
    .getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
}
async function selectGroup(page: Page, name: string) {
  await page.getByRole("group", { name: "編集するキャラ" })
    .getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("group", { name: "編集するキャラ" })
    .getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
}
async function catalog(page: Page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
}

export { key, legacyKey, aPath, bPath, response, mocks, loadPsd, createGroup, selectGroup, catalog };
