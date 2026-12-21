import { isNetworkError } from "@/lib/network-error";

/**
 * A page's loader for one record, for pages people write in. The router loads a page again after
 * each save (and when leaving it is called off); when that finds no network, the page goes on with
 * what it had, instead of an error in place of the page and the words not saved yet.
 */
export function steady<T>(load: (id: string) => Promise<T>) {
	let last: { id: string; data: T } | null = null;
	return async (id: string): Promise<T> => {
		try {
			const data = await load(id);
			// Never on the server, where it would outlive the request.
			if (typeof document !== "undefined") last = { id, data };
			return data;
		} catch (error) {
			if (last?.id === id && isNetworkError(error)) return last.data;
			throw error;
		}
	};
}
