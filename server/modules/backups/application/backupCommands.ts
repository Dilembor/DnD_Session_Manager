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

export function parseArchivePayload(buffer: Buffer | null | undefined): Record<string, unknown> {
	if (!buffer) {
		const error: HttpError = new Error("Archive file was not provided.");
		error.status = 400;
		throw error;
	}
	const isGzip = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
	const raw = isGzip ? zlib.gunzipSync(buffer) : buffer;
	return JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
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
	return {
		buffer: zlib.gzipSync(Buffer.from(JSON.stringify(payload), "utf8")),
		contentType: "application/gzip",
		filename,
	};
}

export function createBackupCommands(
	repository: BackupRepository,
	{ now = () => new Date() }: { now?: () => Date } = {},
) {
	const date = () => now().toISOString().slice(0, 10);

	async function importBundles(bundles: unknown[], strategy: ImportStrategy): Promise<void> {
		if (strategy === "wipe_and_replace") await repository.clearAllCampaignData();
		for (const bundle of bundles) {
			const rec = bundle as { meta?: { id?: string } } | null | undefined;
			if (
				strategy === "replace_by_id" &&
				rec?.meta?.id !== undefined &&
				rec?.meta?.id !== null
			) {
				const existingSlug = await repository.findCampaignSlugById(rec.meta.id);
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

	return {
		async exportAll() {
			const slugs = await repository.listCampaignSlugs();
			return Promise.all(slugs.map(repository.exportCampaignBundle));
		},
		async exportAllArchive() {
			const slugs = await repository.listCampaignSlugs();
			const [campaigns, applicationData] = await Promise.all([
				Promise.all(slugs.map(repository.exportCampaignArchiveBundle)),
				repository.exportApplicationDataArchiveBundle(slugs),
			]);
			return createDownload(
				buildArchivePayload("all", campaigns, now(), applicationData),
				`prm-full-backup-${date()}.prma.gz`,
			);
		},
		async exportCampaignArchive({ slug }: { slug: string }) {
			const campaign = await repository.exportCampaignArchiveBundle(slug);
			return createDownload(
				buildArchivePayload("campaign", [campaign], now()),
				`campaign-${slug}-${date()}.prma.gz`,
			);
		},
		async exportPartialArchive({ slug, sections }: { slug: string; sections?: unknown }) {
			return createDownload(
				await repository.exportCampaignPartialArchiveBundle(slug, parseList(sections)),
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
			if (strategy === "wipe_and_replace") await repository.clearAllCampaignData();
			for (const bundle of selected) {
				await repository.importCampaignArchiveBundleWithStrategy(
					bundle as Record<string, unknown>,
					strategy,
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
