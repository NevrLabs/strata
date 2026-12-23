// @ts-nocheck
// K1 negative fixture (design v0.8 D9, §11 R2): a control-plane module imports
// a site store module — under src/control/ only src/store/registry/** is its own.
import { getPage } from '../store/pages'; // expect: K1

export function violation() {
  return getPage;
}
