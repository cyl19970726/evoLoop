/** "Today" is the day of this computer, not the service's: where one day ends and the next begins. */
export const localDay = (at: number | string | Date): string => new Date(at).toLocaleDateString("en-CA");
export const localMidnight = (at: number | Date): Date => { const day = new Date(at); day.setHours(0, 0, 0, 0); return day; };
