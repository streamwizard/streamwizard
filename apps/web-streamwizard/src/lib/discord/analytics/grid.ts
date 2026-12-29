// The parts of the page share six columns. Every part is always there, also
// without numbers, so the rows stay full whatever a server has.

export const GRID = "grid grid-cols-1 gap-4 @3xl:grid-cols-6";
export const FULL = "@3xl:col-span-6";
export const TWO_THIRDS = "@3xl:col-span-6 @5xl:col-span-4";
export const ONE_THIRD = "@3xl:col-span-6 @5xl:col-span-2";
/** Two next to each other, or three when there is room. Four of them leave two thirds of the last row for a big one. */
export const SMALL = "@3xl:col-span-3 @5xl:col-span-2";
