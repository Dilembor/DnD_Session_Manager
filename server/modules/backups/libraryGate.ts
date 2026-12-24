import type { RequestHandler } from "express";

// Ordinary writes can overlap. Replacing the library waits for earlier writes and
// blocks subsequent ones through the final snapshot, safety copy and history reset.
export function createLibraryGate() {
	let barrier = Promise.resolve();
	const writes = new Set<Promise<void>>();
	function exclusive<T>(operation: () => Promise<T>) {
		const ready = Promise.all([barrier, ...writes]);
		const result = ready.then(operation);
		barrier = result.then(
			() => {},
			() => {},
		);
		return result;
	}
	function write(operation: () => Promise<void>) {
		const result = barrier.then(operation);
		const pending = result.catch(() => {});
		writes.add(pending);
		void pending.then(() => writes.delete(pending));
		return result;
	}
	return { exclusive, write };
}

export const libraryGate = createLibraryGate();

export const guardLibraryWrites: RequestHandler = (req, res, next) => {
	if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
	// Import handlers own their exclusive section until persistence completes,
	// even if the client disconnects before the response is sent.
	if (
		/^\/(?:import-all|import-archive)\/?$/i.test(req.path) ||
		/^\/backup-library\//i.test(req.path)
	)
		return next();
	void libraryGate
		.write(
			() =>
				new Promise<void>((resolve) => {
					if (res.destroyed || res.writableEnded) return resolve();
					const release = () => {
						res.off("finish", release);
						res.off("close", release);
						resolve();
					};
					res.once("finish", release);
					res.once("close", release);
					next();
				}),
		)
		.catch(next);
};
