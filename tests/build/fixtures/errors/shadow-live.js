import { live } from "./live.js";
export function read() { return live; }
export function bad() {
  const live = 5;
  return live;
}
