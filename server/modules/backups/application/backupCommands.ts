import zlib from "node:zlib";
import type { HttpError } from "../../../shared/types.ts";
import type { BackupRepository } from "./ports/backupRepository.ts";

export type ImportStrategy = "append" | "replace_by_id" | "wipe_and_replace";

export function parseList(value: unknown): string[] {
	return String(value || "")
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
}

export function normalizeImportStrategy(strategy: unknown): ImportStrategy {
	const value = String(strategy || "append").toLowerCase();
	return value === "append" || value === "replace_by_id" || value === "wipe_and_replace"
		? value
		: "append";
}

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;

function checkArchiveSize(bytes: Buffer) {
	if (bytes.length > MAX_ARCHIVE_BYTES)
		throw Object.assign(new Error("Archive exceeds 512 MiB."), { status: 413 });
}

export function parseArchivePayload(buffer: Buffer | null | undefined): Record<string, unknown> {
	if (!buffer) {
		const error: HttpError = new Error("Archive file was not provided.");
		error.status = 400;
		throw error;
	}
	checkArchiveSize(buffer);
	const isGzip = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
	try {
		const raw = isGzip ? zlib.gunzipSync(buffer, { maxOutputLength: MAX_ARCHIVE_BYTES }) : buffer;
		return JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
	} catch (cause) {
		const tooLarge = (cause as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE";
		throw Object.assign(new Error(tooLarge ? "Archive exceeds 512 MiB." : "Invalid archive file.", { cause }), {
			status: tooLarge ? 413 : 400,
		});
	}
}

function buildArchivePayload(
	scope: string,
	campaigns: unknown[],
	exportedAt: Date,
	applicationData?: unknown,
) {
	return {
		version: 3,
		scope,
		exportedAt: exportedAt.toISOString(),
		campaigns,
		...(applicationData === undefined ? {} : { applicationData }),
	};
}

export function createDownload(payload: unknown, filename: string) {
	const raw = Buffer.from(JSON.stringify(payload), "utf8");
	checkArchiveSize(raw);
	return {
		buffer: zlib.gzipSync(raw),
		contentType: "application/gzip",
		filename,
	};
}

function prevalidateCampaignBundles(entries: unknown[]): void {
	for (const rawEntry of entries) {
		const entry = rawEntry as Record<string, unknown> | null | undefined;
		const bundle =
			entry && typeof entry === "object" && !Array.isArray(entry) &&
			entry.bundle && typeof entry.bundle === "object" && !Array.isArray(entry.bundle)
				? (entry.bundle as Record<string, unknown>)
				: entry;
		const meta = bundle?.meta as Record<string, unknown> | undefined;
		if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
			const error: HttpError = new Error("Invalid bundle format.");
			error.status = 400;
			throw error;
		}
		if (Array.isArray(bundle?.aiResponses)) {
			for (const resp of bundle.aiResponses) {
				if (!resp || typeof resp !== "object" || Array.isArray(resp)) {
					const error: HttpError = new Error("AI response entry must be an object.");
					error.status = 400;
					throw error;
				}
				const changes = (resp as Record<string, unknown>).changes as Record<string, unknown> | undefined;
				if (changes?.resources !== undefined) {
					if (
						!Array.isArray(changes.resources) ||
						changes.resources.some((r) => !r || typeof r !== "object" || Array.isArray(r))
					) {
						const error: HttpError = new Error("AI response change resource must be an object.");
						error.status = 400;
						throw error;
					}
				}
			}
		}
		const images = entry && typeof entry === "object" && !Array.isArray(entry) ? entry.images : undefined;
		if (images !== undefined) {
			if (
				!Array.isArray(images) ||
				images.some(
					(img) =>
						!img ||
						typeof img !== "object" ||
						Array.isArray(img) ||
						((img as Record<string, unknown>).base64 !== undefined &&
							typeof (img as Record<string, unknown>).base64 !== "string"),
				)
			) {
				const error: HttpError = new Error("Invalid archive image entry.");
				error.status = 400;
				throw error;
			}
		}
	}
}

export function createBackupCommands(
	repository: BackupRepository,
	{ now = () => new Date() }: { now?: () => Date } = {},
) {
	const date = () => now().toISOString().slice(0, 10);
	const snapshot = <T>(read: () => Promise<T>) =>
		repository.withArchiveSnapshot ? repository.withArchiveSnapshot(read) : read();

	async function resolveBatchReplaceTargets(
		entries: unknown[],
	): Promise<Map<string, string | null>> {
		const targets = new Map<string, string | null>();
		const useSlugsLookup = typeof repository.findCampaignSlugsById === "function";
		for (const entry of entries) {
			const rec = entry as Record<string, unknown> | null | undefined;
			const inner =
				rec?.bundle && typeof rec.bundle === "object" && !Array.isArray(rec.bundle)
					? (rec.bundle as Record<string, unknown>)
					: rec;
			const rawMetaId = (inner?.meta as { id?: unknown } | undefined)?.id;
			const rawId =
				rawMetaId !== undefined &&
				rawMetaId !== null &&
				String(rawMetaId).trim() !== ""
					? String(rawMetaId)
					: null;
			if (rawId === null || targets.has(rawId)) continue;
			if (useSlugsLookup) {
				const matches = await repository.findCampaignSlugsById!(rawId);
				if (matches.length > 1) {
					const error: HttpError = new Error(
						"Multiple campaigns share this ID; cannot safely replace by ID.",
					);
					error.status = 409;
					throw error;
				}
				targets.set(rawId, matches[0] || null);
			} else {
				targets.set(rawId, await repository.findCampaignSlugById(rawId));
			}
		}
		return targets;
	}

	async function importBundles(bundles: unknown[], strategy: ImportStrategy): Promise<void> {
		prevalidateCampaignBundles(bundles);
		if (strategy !== "wipe_and_replace" && repository.importArchiveBatchWithStrategy) {
			await repository.importArchiveBatchWithStrategy({
				entries: bundles as Record<string, unknown>[],
				strategy,
			});
			return;
		}
		const replaceTargets =
			strategy === "replace_by_id" ? await resolveBatchReplaceTargets(bundles) : null;
		if (
			strategy === "wipe_and_replace" &&
			typeof repository.replaceAllFromArchive === "function"
		) {
			await repository.replaceAllFromArchive({
				entries: bundles,
				applicationData: null,
				preserveImages: false,
			});
			return;
		}
		if (strategy === "wipe_and_replace") await repository.clearAllCampaignData();
		const seenIds = new Set<string>();
		for (const bundle of bundles) {
			const rec = bundle as { meta?: { id?: string | number } } | null | undefined;
			const rawId =
				rec?.meta?.id !== undefined &&
				rec?.meta?.id !== null &&
				String(rec.meta.id).trim() !== ""
					? String(rec.meta.id)
					: null;
			const alreadySeen = rawId !== null && seenIds.has(rawId);
			if (rawId !== null) seenIds.add(rawId);
			if (replaceTargets && rawId !== null && !alreadySeen) {
				const existingSlug = replaceTargets.get(rawId) || null;
				if (existingSlug) {
					await repository.importCampaignBundle(bundle as Record<string, unknown>, {
						forcedSlug: existingSlug,
						replaceExisting: true,
					});
					continue;
				}
			}
			await repository.importCampaignBundle(bundle as Record<string, unknown>);
		}
	}

	async function allPayload() {
		const [campaigns, applicationData] = await snapshot(async () => {
			const slugs = await repository.listCampaignSlugs();
			return Promise.all([
				Promise.all(slugs.map(repository.exportCampaignArchiveBundle)),
				repository.exportApplicationDataArchiveBundle(slugs),
			]);
		});
		return buildArchivePayload("all", campaigns, now(), applicationData);
	}

	return {
		exportAll() {
			return snapshot(async () => {
				const slugs = await repository.listCampaignSlugs();
				return Promise.all(slugs.map(repository.exportCampaignBundle));
			});
		},
		exportSyncPayload: allPayload,
		async exportAllArchive() {
			return createDownload(await allPayload(), `prm-full-backup-${date()}.prma.gz`);
		},
		async exportCampaignArchive({ slug }: { slug: string }) {
			const campaign = await snapshot(() => repository.exportCampaignArchiveBundle(slug));
			return createDownload(
				buildArchivePayload("campaign", [campaign], now()),
				`campaign-${slug}-${date()}.prma.gz`,
			);
		},
		async exportPartialArchive({ slug, sections }: { slug: string; sections?: unknown }) {
			return createDownload(
				await snapshot(() => repository.exportCampaignPartialArchiveBundle(slug, parseList(sections))),
				`campaign-${slug}-partial-${date()}.prma.gz`,
			);
		},
		async importPartialArchive({
			slug,
			buffer,
			sections,
			payload,
		}: {
			slug: string;
			buffer?: Buffer;
			sections?: unknown;
			payload?: Record<string, unknown>;
		}) {
			const parsed = payload === undefined ? parseArchivePayload(buffer) : payload;
			const campaigns = Array.isArray(parsed?.campaigns) ? parsed.campaigns : null;
			const bundle = (campaigns ? campaigns[0] : parsed) as Record<string, unknown>;
			const selected = parseList(sections);
			return repository.importCampaignPartialArchiveBundle(
				slug,
				selected.length ? { ...bundle, sections: selected } : bundle,
			);
		},
		async importAll({ payload, strategy: rawStrategy }: { payload: unknown; strategy?: unknown }) {
			const strategy = normalizeImportStrategy(rawStrategy);
			const bundles = Array.isArray(payload) ? payload : [payload];
			await importBundles(bundles, strategy);
			return { ok: true, imported: bundles.length, strategy };
		},
		async importArchive({
			buffer,
			payload,
			mode: rawMode,
			strategy: rawStrategy,
		}: {
			buffer?: Buffer;
			payload?: unknown;
			mode?: unknown;
			strategy?: unknown;
		}) {
			const mode = rawMode === "campaign" ? "campaign" : "all";
			const strategy: ImportStrategy =
				mode === "all" ? normalizeImportStrategy(rawStrategy) : "append";
			const parsed = (
				payload === undefined ? parseArchivePayload(buffer) : payload
			) as Record<string, unknown> | unknown[];
			const campaigns = Array.isArray(parsed)
				? parsed
				: Array.isArray(parsed?.campaigns)
					? parsed.campaigns
					: [parsed];
			const selected = mode === "campaign" ? campaigns.slice(0, 1) : campaigns;
			prevalidateCampaignBundles(selected);
			if (
				mode === "all" &&
				strategy === "wipe_and_replace" &&
				typeof repository.replaceAllFromArchive === "function"
			) {
				const appData =
					!Array.isArray(parsed) && parsed?.applicationData && typeof parsed.applicationData === "object"
						? (parsed.applicationData as Record<string, unknown>)
						: null;
				await repository.replaceAllFromArchive({
					entries: selected,
					applicationData: appData,
					preserveImages: true,
				});
				return { ok: true, imported: selected.length, strategy };
			}
			const batchStrategy: "append" | "replace_by_id" =
				strategy === "replace_by_id" ? "replace_by_id" : "append";
			const hasApplicationData =
				mode === "all" &&
				!Array.isArray(parsed) &&
				Boolean(parsed?.applicationData && typeof parsed.applicationData === "object");
			if (
				strategy !== "wipe_and_replace" &&
				(mode === "all" || selected.length > 1 || hasApplicationData) &&
				typeof repository.importArchiveBatchWithStrategy === "function"
			) {
				await repository.importArchiveBatchWithStrategy({
					entries: selected as Record<string, unknown>[],
					applicationData: hasApplicationData
						? ((parsed as Record<string, unknown>).applicationData as Record<string, unknown>)
						: null,
					strategy: batchStrategy,
				});
				return { ok: true, imported: selected.length, strategy };
			}
			if (strategy === "replace_by_id") await resolveBatchReplaceTargets(selected);
			if (strategy === "wipe_and_replace") await repository.clearAllCampaignData();
			const seenIds = new Set<string>();
			for (const entry of selected) {
				const rec = entry as Record<string, unknown> | null | undefined;
				const inner =
					rec?.bundle && typeof rec.bundle === "object" && !Array.isArray(rec.bundle)
						? (rec.bundle as Record<string, unknown>)
						: rec;
				const rawId = (inner?.meta as { id?: unknown } | undefined)?.id;
				const idKey = rawId != null ? String(rawId) : null;
				const entryStrategy: ImportStrategy =
					strategy === "replace_by_id" && idKey !== null && seenIds.has(idKey)
						? "append"
						: strategy;
				if (idKey !== null) seenIds.add(idKey);
				await repository.importCampaignArchiveBundleWithStrategy(
					entry as Record<string, unknown>,
					entryStrategy,
				);
			}
			if (
				mode === "all" &&
				!Array.isArray(parsed) &&
				parsed?.applicationData
			) {
				await repository.importApplicationDataArchiveBundle(
					parsed.applicationData as Record<string, unknown>,
				);
			}
			return { ok: true, imported: selected.length, strategy };
		},
	};
}
