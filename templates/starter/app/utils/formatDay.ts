/** A post's date as its readers see it: "December 31, 2026". */
export const formatDay = (day: string) => new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(day))
