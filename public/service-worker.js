const CACHE_NAME = "prm-api-cache-v2";
const REFERENCE_PATH = /^\/api\/(?:bestiary|spells)\/(?:all|sources|legendarygroups)$/;

const ONE_WEEK = 7 * 24 * 60 * 60 * 1000;

function getCleanHeaders(originalHeaders) {
	const cleanHeaders = new Headers();
	const safeHeaders = ["content-type", "cache-control", "expires"];
	safeHeaders.forEach((headerName) => {
		if (originalHeaders.has(headerName)) {
			cleanHeaders.append(headerName, originalHeaders.get(headerName));
		}
	});
	cleanHeaders.append("sw-fetched-on", Date.now().toString());
	return cleanHeaders;
}

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

function clearAllCaches() {
	return caches.keys().then((cacheNames) => {
		return Promise.all(cacheNames.filter((name) => name.startsWith("prm-api-cache-")).map((cacheName) => caches.delete(cacheName)));
	});
}

self.addEventListener("message", (event) => {
	if (event.data?.type === "CLEAR_CACHES") {
		event.waitUntil(clearAllCaches());
		return;
	}
	if (event.data?.type === "CLEAR_CACHES_AND_SKIP_WAITING") {
		event.waitUntil(clearAllCaches().then(() => self.skipWaiting()));
	}
});

async function referenceResponse(request) {
	let cache;
	let cached;
	try {
		cache = await caches.open(CACHE_NAME);
		cached = await cache.match(request);
		if (cached && Date.now() - Number(cached.headers.get("sw-fetched-on")) < ONE_WEEK) {
			return cached;
		}
	} catch {
		return fetch(request);
	}
	let response;
	try {
		response = await fetch(request);
	} catch (error) {
		if (cached) return cached;
		throw error;
	}
	if (response.status === 200 && !/no-store|no-cache/i.test(response.headers.get("cache-control") || "")) {
		try {
			await cache.put(request, new Response(response.clone().body, {
				headers: getCleanHeaders(response.headers),
			}));
		} catch {
			// Cache quota failures must not prevent reading the network response.
		}
	}
	return response;
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== self.location.origin ||
		url.search || !REFERENCE_PATH.test(url.pathname) ||
		["reload", "no-cache", "no-store"].includes(request.cache) ||
		/no-cache|no-store/i.test(request.headers.get("cache-control") || "")) return;
	event.respondWith(referenceResponse(request));
});
