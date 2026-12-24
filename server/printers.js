// The Bambu Lab printers the app makes projects for. Each one's build volume (mm) is its own profile's printable
// area and height in Bambu Studio; scripts/make-templates.mjs turns its profiles into templates/<id>-<nozzle>-<n>.json.
export const PRINTERS = {
  a1mini: { name: "A1 mini", machine: "Bambu Lab A1 mini", bed: { x: 180, y: 180, z: 180 }, ams: "AMS lite", note: "Small, open frame" },
  a1: { name: "A1", machine: "Bambu Lab A1", bed: { x: 256, y: 256, z: 256 }, ams: "AMS lite", note: "Open frame" },
  p1p: { name: "P1P", machine: "Bambu Lab P1P", bed: { x: 256, y: 256, z: 250 }, ams: "AMS", note: "Open frame" },
  p1s: { name: "P1S", machine: "Bambu Lab P1S", bed: { x: 256, y: 256, z: 250 }, ams: "AMS", note: "Enclosed" },
  p2s: { name: "P2S", machine: "Bambu Lab P2S", bed: { x: 256, y: 256, z: 256 }, ams: "AMS 2 Pro", note: "Enclosed" },
  x1c: { name: "X1 Carbon", machine: "Bambu Lab X1 Carbon", bed: { x: 256, y: 256, z: 250 }, ams: "AMS", note: "Enclosed" },
  x1e: { name: "X1E", machine: "Bambu Lab X1E", bed: { x: 256, y: 256, z: 250 }, ams: "AMS", note: "Enclosed" },
  x2d: { name: "X2D", machine: "Bambu Lab X2D", bed: { x: 256, y: 256, z: 261 }, ams: "AMS 2 Pro", note: "Enclosed, two nozzles" },
  h2s: { name: "H2S", machine: "Bambu Lab H2S", bed: { x: 340, y: 320, z: 340 }, ams: "AMS 2 Pro", note: "Large, enclosed" },
  h2d: { name: "H2D", machine: "Bambu Lab H2D", bed: { x: 350, y: 320, z: 325 }, ams: "AMS 2 Pro", note: "Large, two nozzles" },
  h2dpro: { name: "H2D Pro", machine: "Bambu Lab H2D Pro", bed: { x: 350, y: 320, z: 325 }, ams: "AMS 2 Pro", note: "Large, two nozzles" },
  h2c: { name: "H2C", machine: "Bambu Lab H2C", bed: { x: 330, y: 320, z: 325 }, ams: "AMS 2 Pro", note: "Large, two nozzles" },
};
export const DEFAULT_PRINTER = "p2s";
export const printerOf = (id) => PRINTERS[id] || PRINTERS[DEFAULT_PRINTER];
export const printerId = (id) => (PRINTERS[id] ? id : DEFAULT_PRINTER);
