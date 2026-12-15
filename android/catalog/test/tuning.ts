import manifest from '../tuning/profiles.json' with {type:'json'};
import {bindTuning} from '../tuning/index.ts';
import {renderPolicy} from '../../runtime/policy.ts';
import type {Adapter} from '../tuning/profiles.ts';

export function entry(adapter:Adapter) {
  const sha256=manifest[adapter].sha256;
  return {entry:'fixture',entrySha256:sha256,revision:{modules:{fixture:{sha256}}}};
}

export function policy(boot:any) {
  bindTuning(boot);
  return renderPolicy(boot);
}
