// @ts-nocheck
// K1 positive fixture (design v0.8 D9, §11 R2): the control plane's own store
// is the registry's — its import is allowed.
import { getSite } from '../store/registry/sites'; // expect: none

export function allowed() {
  return getSite;
}
