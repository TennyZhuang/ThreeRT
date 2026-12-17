// Light objects usually survive a change of time of day. Keep the effective
// energy, not just their IDs. Compare consecutive frames (never the oldest
// accumulated frame), so a slow orbit or a fade can keep converging.
import * as T from "three/webgpu";

export class LightHistory {
  private readonly values: number[] = [];
  private cursor = 0;
  private cut = false;
  private environment: T.Texture | null = null;
  private intensity = 0;
  private readonly rotation = new T.Quaternion();
  private readonly next = new T.Quaternion();

  private vector(x: number, y: number, z: number, floor: number, relative = 0) {
    const v = this.values;
    const i = this.cursor;
    if (!this.cut && i + 2 < v.length) {
      const dx = x - v[i], dy = y - v[i + 1], dz = z - v[i + 2];
      // Compare the whole RGB vector. Turning on a tiny blue component
      // in a bright red source shouldn't be treated as a cut.
      const scale = relative ? Math.max(x*x + y*y + z*z, v[i]**2 + v[i + 1]**2 + v[i + 2]**2) : 0;
      this.cut = dx*dx + dy*dy + dz*dz > floor*floor + relative*relative*scale;
    }
    v[i] = x;
    v[i + 1] = y;
    v[i + 2] = z;
    this.cursor += 3;
  }

  update(params: Float32Array, scene: T.Scene, selected: readonly T.Light[], lights = selected) {
    this.cursor = 0;
    this.cut = this.environment !== scene.environment;
    this.environment = scene.environment;
    if (this.environment) {
      const value = scene.environmentIntensity;
      this.next.setFromEuler(scene.environmentRotation);
      if (Math.abs(value - this.intensity) > 0.01 + 0.45 * Math.max(value, this.intensity) ||
          Math.abs(this.rotation.dot(this.next)) < 0.985) this.cut = true;
      this.intensity = value;
      this.rotation.copy(this.next);
    }
    // Reuse the world-space directions already written by LightWriter.
    // Oversized position jumps follow the camera's four-unit cut rule.
    for (let i = 0; i < selected.length; i++) {
      if (this.values[this.cursor] !== selected[i].id) this.cut = true;
      this.values[this.cursor++] = selected[i].id;
      const offset = 16 + i * 4;
      const local = params[offset + 3] > 0;
      // A sun can hand its slot to the moon at zero power. Remember its
      // new direction without invalidating every pixel at the horizon.
      // A sudden power change still triggers the RGB test below.
      const at = 40 + i * 4;
      const faint = !local && params[at]**2 + params[at+1]**2 + params[at+2]**2 < 0.05**2;
      this.vector(params[offset], params[offset + 1], params[offset + 2], local ? 4 : faint ? Infinity : 0.35);
      this.vector(params[28 + i], 0, 0, 0.005, 0.45);
      if (selected[i] instanceof T.SpotLight) {
        const spot = 84 + i * 4;
        this.vector(params[spot], params[spot + 1], params[spot + 2], 0.35);
      }
    }
    // Include bounced light from emitters outside the three shadow slots.
    for (const light of lights) {
      const { color: c, intensity: k } = light;
      const local = light instanceof T.PointLight || light instanceof T.SpotLight;
      this.vector(c.r*k, c.g*k, c.b*k, local ? 0.5 : 0.05, 0.45);
      if (light instanceof T.HemisphereLight) {
        const g = light.groundColor;
        this.vector(g.r*k, g.g*k, g.b*k, 0.05, 0.45);
      }
    }
    if (this.values.length !== this.cursor) this.cut = true;
    this.values.length = this.cursor;
    return this.cut;
  }
}
