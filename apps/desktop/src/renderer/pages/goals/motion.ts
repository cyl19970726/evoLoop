/** The person asked their computer for less motion. */
export const still = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
