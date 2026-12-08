/** "1 cookie", "2 cookies". */
export const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
