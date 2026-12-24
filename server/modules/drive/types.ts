export type Inventory = Map<string, string>;
export type Parallel = <T>(
	items: Iterable<T>,
	fn: (item: T) => Promise<void>,
) => Promise<void>;
export type DriveClient = (url: string, options?: RequestInit) => Promise<Response>;
export interface SyncOptions {
	direction?: "drive" | "local" | "sync" | "download" | "restore";
	restore?: string;
	confirm?: string;
}
export type Mode = "manual" | "startup" | "exit";
export interface Lifecycle {
	exclusive?<T>(operation: () => Promise<T>): Promise<T>;
	notify?(): void;
	clearCampaign?(slug: string): Promise<void>;
}
