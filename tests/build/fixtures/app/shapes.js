(globalThis.__glFixtureLog ||= []).push('shapes');
import { add, mul } from './math.js';

export class Vec {
  #secret = 7;
  static ZERO = new Vec(0, 0);
  constructor(x, y) { this.x = x; this.y = y; }
  plus(o) { return new Vec(add(this.x, o.x), add(this.y, o.y)); }
  get lengthSq() { return add(mul(this.x, this.x), mul(this.y, this.y)); }
  secret() { return this.#secret; }
  static from(arr) { return new Vec(arr[0], arr[1]); }
  toJSON() { return { kind: 'Vec', x: this.x, y: this.y }; }
}

export class Vec3 extends Vec {
  constructor(x, y, z) { super(x, y); this.z = z; }
  get lengthSq() { return super.lengthSq + this.z * this.z; }
  toJSON() { return { ...super.toJSON(), kind: 'Vec3', z: this.z }; }
}
