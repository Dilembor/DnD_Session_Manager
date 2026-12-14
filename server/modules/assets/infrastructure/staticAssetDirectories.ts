import path from "node:path";

export interface StaticAssetStorage {
	BESTIARY_DIR: string;
	IMAGES_DIR: string;
}

export interface StaticAssetDirectories {
	readonly bestiaryTokens: string;
	readonly images: string;
}

export function createStaticAssetDirectories(
	storage: StaticAssetStorage,
): StaticAssetDirectories {
	return Object.freeze({
		bestiaryTokens: path.join(storage.BESTIARY_DIR, "tokens"),
		images: storage.IMAGES_DIR,
	});
}
