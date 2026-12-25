import { request } from "../../../shared/api/index.ts";

export interface EncounterTemplateMonster extends Record<string, unknown> {
	id?: string | number;
	instanceId?: string;
	name?: string;
	currentHp?: unknown;
	hit_points?: unknown;
	encounterConditions?: string[];
	initiative?: number | null;
	participantType?: string;
}

export interface EncounterTemplateRecord extends Record<string, unknown> {
	id: string;
	name: string;
	description: string;
	tags: string[];
	order: number;
	createdAt: string;
	updatedAt: string;
	monsters: EncounterTemplateMonster[];
	dmBoard?: Record<string, unknown>;
}

export interface EncounterTemplateCreatePayload {
	name: string;
	description?: string;
	tags?: string[];
	monsters?: EncounterTemplateMonster[];
	dmBoard?: Record<string, unknown>;
}

export interface EncounterTemplateUpdatePayload {
	name?: string;
	description?: string;
	tags?: string[];
	monsters?: EncounterTemplateMonster[];
	dmBoard?: Record<string, unknown> | null;
}

const BASE_PATH = "/encounter-templates";
const itemPath = (id: string) => `${BASE_PATH}/${encodeURIComponent(id)}`;

export const encounterTemplateApi = {
	list: (options: RequestInit = {}) =>
		request<EncounterTemplateRecord[]>(BASE_PATH, options),
	get: (id: string, options: RequestInit = {}) =>
		request<EncounterTemplateRecord>(itemPath(id), options),
	create: (payload: EncounterTemplateCreatePayload) =>
		request<EncounterTemplateRecord>(BASE_PATH, {
			method: "POST",
			body: JSON.stringify(payload),
		}),
	update: (id: string, patch: EncounterTemplateUpdatePayload) =>
		request<EncounterTemplateRecord>(itemPath(id), {
			method: "PATCH",
			body: JSON.stringify(patch),
		}),
	duplicate: (id: string, name?: string) =>
		request<EncounterTemplateRecord>(`${itemPath(id)}/duplicate`, {
			method: "POST",
			body: JSON.stringify(name ? { name } : {}),
		}),
	remove: (id: string) =>
		request<void>(itemPath(id), { method: "DELETE" }),
	reorder: (orders: Record<string, number>) =>
		request<EncounterTemplateRecord[]>(`${BASE_PATH}/reorder`, {
			method: "POST",
			body: JSON.stringify({ orders }),
		}),
};
