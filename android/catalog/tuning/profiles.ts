import manifest from './profiles.json' with {type:'json'};

type Choice = 'quality' | 'performance';
type Preset = 'mobile' | 'rapid';
export type Adapter = keyof typeof manifest;
type Profile = {adapter: Adapter; sha256: string; auto: Choice; quality: Preset; performance: Preset};

const profiles = new Map<string, Profile>();
for (const adapter of Object.keys(manifest) as Adapter[]) {
  const item = manifest[adapter];
  if (!/^[a-z0-9-]+$/.test(adapter) || !/^[0-9a-f]{64}$/.test(item.sha256) || profiles.has(item.sha256) ||
      !['quality','performance'].includes(item.auto) ||
      ![item.quality,item.performance].every(p => p === 'mobile' || p === 'rapid')) {
    throw Error('Invalid or duplicate catalog profile ' + adapter);
  }
  profiles.set(item.sha256, Object.freeze({...item, adapter}) as Profile);
}

export function profileFor(digest: string | undefined) {
  return digest ? profiles.get(digest) : undefined;
}

export function entryProfile(game: any) {
  const digest = game?.revision?.modules?.[game.entry]?.sha256;
  if (game?.entrySha256 && digest !== game.entrySha256) return;
  return profileFor(digest);
}

export function graphicsPresets(digest: string) {
  const p = profileFor(digest);
  if (p) return {auto:p[p.auto], quality:p.quality, performance:p.performance};
}
