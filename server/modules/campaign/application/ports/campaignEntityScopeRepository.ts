import type {
	CampaignEntityRecord,
	CampaignEntityType,
} from "./campaignEntityRepository.ts";
import type { SessionRecord } from "../../../session/application/ports/sessionRepository.ts";

export interface CampaignEntityScopeRepository {
	readEntity(
		campaignSlug: string,
		type: CampaignEntityType,
		entitySlug: string,
	): Promise<CampaignEntityRecord>;
	writeEntity(
		campaignSlug: string,
		type: CampaignEntityType,
		entitySlug: string,
		entity: CampaignEntityRecord,
	): Promise<CampaignEntityRecord>;
	deleteEntity(campaignSlug: string, type: CampaignEntityType, entitySlug: string): Promise<void>;
	readSession(campaignSlug: string, fileName: string): Promise<SessionRecord>;
	writeSession(
		campaignSlug: string,
		fileName: string,
		session: SessionRecord,
	): Promise<SessionRecord & { fileName: string }>;
	sanitizeName(name: unknown): string;
	toSlug(name: string): string;
	ensureUniqueSlug(
		campaignSlug: string,
		type: CampaignEntityType,
		baseSlug: string,
		currentSlug?: string,
	): Promise<string>;
}

const REQUIRED_METHODS: readonly (keyof CampaignEntityScopeRepository)[] = Object.freeze([
	"readEntity",
	"writeEntity",
	"deleteEntity",
	"readSession",
	"writeSession",
	"sanitizeName",
	"toSlug",
	"ensureUniqueSlug",
]);

export function createCampaignEntityScopeRepositoryPort(
	implementation: CampaignEntityScopeRepository = {} as CampaignEntityScopeRepository,
): Readonly<CampaignEntityScopeRepository> {
	for (const method of REQUIRED_METHODS) {
		if (typeof implementation[method] !== "function") {
			throw new TypeError(`Campaign entity scope repository requires ${method}().`);
		}
	}
	return Object.freeze(
		Object.fromEntries(
			REQUIRED_METHODS.map((method) => [
				method,
				(implementation[method] as (...args: unknown[]) => unknown).bind(implementation),
			]),
		),
	) as Readonly<CampaignEntityScopeRepository>;
}
