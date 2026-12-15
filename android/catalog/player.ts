import {pagePointer} from './capabilities.ts';
import {runPlayer} from '../runtime/player.ts';
import {activate, launchModules, type Extension} from './tuning/bind.ts';

const host = globalThis as any;
const boot = host.__boot;
const extension:Extension|undefined = host.__threeRTAdapter;
const choice = activate(boot,extension);
delete host.__threeRTAdapter;
if (boot.diagnostic) host.__androidPost(JSON.stringify({
  type:'diagnostic', graphics:boot.quality, tuning:choice ?? 'generic', preset:boot.preset,
}));
const {revision,entry} = boot.game;
const modules = launchModules(revision.modules,entry,choice ? extension?.additions : undefined);
const scheme = boot.input?.scheme ?? (boot.input?.mode === 'gamepad' ? 'gamepad' : 'touch');
runPlayer(modules,pagePointer(boot.game.input,scheme) === 'coarse');
