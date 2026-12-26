import { expect, type Page } from "@playwright/test";

export function libraryOf(profile: unknown) {
  return { format: "tachie-motion-character-library", version: 1, selectedId: "entry",
    characters: [{ id: "entry", name: "テスト", profile }] };
}

export async function registerForProduction(page: Page, id: string, name: string, profile: any) {
  await page.evaluate(({ id, name, profile }) => {
    const key = "tachie-motion.character-drafts.v1";
    const value = JSON.parse(localStorage.getItem(key) ?? '{"version":1,"groups":[]}');
    value.selectedId = id;
    value.groups.push({ id, name, draft: { version: 2, path: profile.source.path,
      fingerprint: profile.source.fingerprint, collection: profile.collection, nameDrafts: {} } });
    localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }, { id, name, profile });
  const select = page.getByLabel("登録済みキャラ", { exact: true });
  await expect(select).toBeEnabled();
  await select.selectOption(id);
  await page.getByRole("button", { name: "選択したキャラを追加" }).click();
}
