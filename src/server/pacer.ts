/**
 * The rate of each sending account, as slots: every send takes the next one and waits for it. Kept
 * by the Dispatcher alone (in memory), so every Worker and every object that sends shares it.
 *
 * When SES says it's too fast (another app uses the account, or AWS lowered its rate), the account
 * goes at half the rate at once, for everyone, and climbs back to all of it over RECOVER_MS.
 */

/** From nothing back to the whole rate; from half of it, half as long. */
const RECOVER_MS = 40_000;
/** Refusals this close together are one: the emails that were under way when it started. */
const SAME_THROTTLE_MS = 1000;
/** Nobody sends on the account for this long after SES says it's too fast. */
const PAUSE_MS = 500;

interface Account {
	/** When its next slot is. */
	nextFree: number;
	/** The part of its rate it goes at since `since` (it grows from there). */
	share: number;
	since: number;
}

export class Pacer {
	private accounts = new Map<string, Account>();

	/** The part of the account's rate it goes at now: 1 unless SES refused some lately. */
	share(key: string, now: number): number {
		const a = this.accounts.get(key);
		return a ? Math.min(1, a.share + Math.max(0, now - a.since) / RECOVER_MS) : 1;
	}

	/** The next slot at `perSecond`: how long to wait for it. `throttled`: SES just refused one. */
	reserve(key: string, perSecond: number, throttled: boolean, now: number): number {
		const rate = Number.isFinite(perSecond) && perSecond > 0 ? perSecond : 1;
		const a = this.accounts.get(key) ?? { nextFree: 0, share: 1, since: 0 };
		let share = this.share(key, now);
		if (throttled && (a.share === 1 || now - a.since >= SAME_THROTTLE_MS)) {
			// Never under one a second (or its whole rate, for one that has less).
			share = Math.max(share / 2, Math.min(1, 1 / rate));
			a.share = share;
			a.since = now;
			a.nextFree = Math.max(a.nextFree, now + PAUSE_MS);
		} else if (share === 1) a.share = 1;
		const at = Math.max(now, a.nextFree);
		a.nextFree = at + 1000 / (rate * share);
		this.accounts.set(key, a);
		return at - now;
	}
}
