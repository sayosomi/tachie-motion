import type { CatalogSnapshot } from "./characterDraftCatalog";
import { profileFromDraft, verifyProfile } from "./characterLibrary";
import type { NextProjectFile } from "./multiProjectFile";
import { parseCharacterProfile } from "./characterProfile";

const key = (name: string) => name.trim().normalize("NFC").toLocaleLowerCase();

// Production owns its existing presets, defaults, and animation references.
export function expressionUpdates(characters: NextProjectFile["characters"], snapshot: CatalogSnapshot) {
  return characters.flatMap(character => {
    const group = snapshot.catalog.groups.find(g => g.id === character.id);
    const { source, collection } = character.profile;
    const ids = new Set(collection.items.map(p => p.id));
    if (!group?.draft || !group.draft.collection.items.some(p => !ids.has(p.id))) return [];
    return [async (current: NextProjectFile["characters"]) => {
      const incoming = profileFromDraft(group);
      if (source.path !== incoming.source.path || source.fingerprint !== incoming.source.fingerprint ||
          JSON.stringify(source.layerPaths) !== JSON.stringify(incoming.source.layerPaths)) {
        throw new Error("制作中のPSDと一致しません。");
      }
      const names = new Set(collection.items.map(p => key(p.name)));
      const additions = incoming.collection.items.filter(p => !ids.has(p.id)).map(p => {
        let name = p.name;
        for (let n = 2; names.has(key(name)); n++) name = p.name + " (" + n + ")";
        names.add(key(name));
        return { ...p, name };
      });
      // Bind a previously unconfigured motion channel only when a new preset uses it.
      const prior = collection.motionGroups;
      const incomingGroups = incoming.collection.motionGroups;
      const mouth = prior?.mouth.length ? prior.mouth :
        additions.some(p => p.openMouth || p.aiueoMouth) ? incomingGroups?.mouth : undefined;
      const eyes = prior?.eyes?.length ? prior.eyes :
        additions.some(p => p.eyes) ? incomingGroups?.eyes : undefined;
      const profile = { ...character.profile, collection: {
        ...collection,
        ...(mouth?.length || eyes?.length ? { motionGroups: { mouth: mouth ?? [], eyes } } : {}),
        items: [...collection.items, ...additions],
      } };
      const verified = parseCharacterProfile(JSON.stringify(profile));
      await verifyProfile(verified);
      return current.map(c => c.id === character.id ? { ...c, profile: verified } : c);
    }];
  });
}
