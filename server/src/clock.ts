/** Source of the current time; inject a fake to test expiry. */
export type Clock = () => Date

export const systemClock: Clock = () => new Date()
