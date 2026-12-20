// One shared manifold-3d instance: solids made by one instance can't be combined with another's.
import Module from "manifold-3d";

export const wasm = await Module();
wasm.setup();
