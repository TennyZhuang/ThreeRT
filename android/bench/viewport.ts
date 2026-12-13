import {controlHeight} from '../runtime/scaler.ts';

// The development-only reference uses the same viewport constraint as ThreeRT.
export function pinViewport(renderer:any,boot:any) {
  if(boot?.benchmark&&boot.fixed)controlHeight(renderer,boot.resolution);
}
