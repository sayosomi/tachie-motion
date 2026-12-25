// A copied character can share every preset ID with its source. History
// entries must never select a detail in a different character's collection.
export function currentPresetId(characterId: string | null): string | null {
  const query = new URLSearchParams(location.search);
  return query.get("presetCharacter") === characterId ? query.get("preset") : null;
}

export function presetUrl(id: string | null, characterId: string | null): string {
  const next = new URL(location.href);
  if (id) next.searchParams.set("preset", id);
  else next.searchParams.delete("preset");
  if (id && characterId) next.searchParams.set("presetCharacter", characterId);
  else next.searchParams.delete("presetCharacter");
  return next.pathname + next.search + next.hash;
}
