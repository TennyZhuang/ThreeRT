import {guardShadowToggle, planarRoughness} from '../../runtime/lighting.ts';
import {withEdits, type Edit, type Modules} from '../../runtime/modules.ts';
import type {RenderPolicy} from '../../runtime/policy.ts';

const services = {guardShadowToggle, planarRoughness};
export type Choice = 'quality' | 'performance';
export type Factory = (boot:any, choice:Choice, host:typeof services) => RenderPolicy;
export type Extension = {sha256:string; auto:Choice; create:Factory; additions?:Edit[]};

export function launchModules(modules:Modules, entry:string, additions?:Edit[]):Modules {
  if (!additions?.length) return modules;
  return {...modules, [entry]:withEdits(modules[entry],additions)};
}

// Accept only the extension shipped with this verified entry. A missing
// adapter never disables the renderer's general adaptive policy.
export function activate(boot:any, extension?:Extension) {
  if (!boot) return;
  delete boot.renderPolicy;
  if (!extension || boot.generic) return;
  const game = boot.game;
  const digest = game?.revision?.modules?.[game.entry]?.sha256;
  if (!digest || digest !== extension.sha256 || (game.entrySha256 && digest !== game.entrySha256)) return;
  const choice:Choice = boot.quality === 'performance' || boot.quality === 'quality' ? boot.quality : extension.auto;
  boot.renderPolicy = extension.create(boot,choice,services);
  return choice;
}
