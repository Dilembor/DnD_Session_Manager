import type {
	CampaignRecord,
	CampaignRepository,
} from "./ports/campaignRepository.ts";

interface HttpError extends Error {
	status?: number;
}

export interface CampaignCommandOptions {
	now?: () => Date;
	createNoteId?: () => number;
}

function fail(message: string, status: number): never {
	const error = new Error(message) as HttpError;
	error.status = status;
	throw error;
}

export function createCampaignCommands(
	repository: CampaignRepository,
	{
		now = () => new Date(),
		createNoteId = () => Date.now(),
	}: CampaignCommandOptions = {},
) {
	return {
		list() {
			return repository.list();
		},

		async create({ payload = {} }: { payload?: Record<string, unknown> }) {
			const name = repository.sanitizeName(payload.name);
			if (!name) fail("Campaign name is required.", 400);
			const slug = await repository.ensureUniqueSlug(repository.toSlug(name));
			const campaign: CampaignRecord = {
				id: repository.createId(),
				slug,
				name,
				...(typeof payload.description === "string"
					? { description: payload.description }
					: {}),
				completed: false,
				completedAt: null,
				order: 0,
				createdAt: now().toISOString(),
				notes: [
					{ id: createNoteId(), title: "", text: "", collapsed: false },
				],
			};
			await repository.initialize(slug);
			return repository.write(slug, campaign);
		},

		async update({
			slug,
			patch = {},
		}: {
			slug: string;
			patch?: Record<string, unknown>;
		}) {
			if (!(await repository.metaExists(slug))) {
				fail("Campaign not found.", 404);
			}
			const current = await repository.read(slug);
			const name = patch.name
				? repository.sanitizeName(patch.name)
				: current.name;
			if (!name) fail("Campaign name cannot be empty.", 400);
			const nextSlug =
				patch.name && name !== current.name
					? await repository.ensureUniqueSlug(repository.toSlug(name), slug)
					: slug;
			if (nextSlug !== slug) await repository.rename(slug, nextSlug);
			let updated: CampaignRecord = {
				...current,
				...patch,
				id: current.id,
				createdAt: current.createdAt,
				slug: nextSlug,
				name,
			};
			updated = repository.replaceImageSlugReferences(updated, slug, nextSlug);
			if (Object.prototype.hasOwnProperty.call(patch, "ignoreSourcesList")) {
				updated.ignoreSourcesList = repository.normalizeSourceList(
					patch.ignoreSourcesList,
				);
			}
			if (Object.prototype.hasOwnProperty.call(patch, "simplifiedNotes")) {
				updated.simplifiedNotes = Boolean(patch.simplifiedNotes);
			}
			return repository.write(nextSlug, updated);
		},

		async remove({
			slug,
			moveImagesToGeneral = false,
		}: {
			slug: string;
			moveImagesToGeneral?: boolean;
		}) {
			if (!(await repository.dataExists(slug))) {
				fail("Campaign not found.", 404);
			}
			await repository.remove(slug, { moveImagesToGeneral });
		},

		async getImageStatus({ slug }: { slug: string }) {
			return { hasImages: await repository.hasImages(slug) };
		},

		export({ slug }: { slug: string }) {
			return repository.exportBundle(slug);
		},

		async reorder({ orders }: { orders: unknown }) {
			if (!orders || typeof orders !== "object" || Array.isArray(orders)) {
				fail("Campaign orders are required.", 400);
			}
			for (const [slug, order] of Object.entries(
				orders as Record<string, unknown>,
			)) {
				if (!(await repository.metaExists(slug))) continue;
				const campaign = await repository.read(slug);
				await repository.write(slug, {
					...campaign,
					order: order as number | undefined,
				});
			}
			return { ok: true as const };
		},
	};
}
