type LL = [number, number];
export const ALIGN: {
  sampleM: number;
  lookM: number;
  minShiftM: number;
  maxShiftM: number;
  maxSpreadM: number;
  minSamples: number;
  parallelCos: number;
};
export function laneShift(coords: LL[], routeLines: LL[][], widthM?: number): number;
export function shiftLine(coords: LL[], off: number): LL[];
export function shiftVector(coords: LL[], off: number): [number, number];
export function translate(coords: LL[], d: [number, number]): LL[];
