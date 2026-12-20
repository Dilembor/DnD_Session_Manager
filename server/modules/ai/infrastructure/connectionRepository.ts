import { randomUUID } from "node:crypto";
import { defaultOllamaEndpoint } from "./ollamaGateway.ts";
import type { SqliteDatabase } from "../../../db/sqliteClient.ts";

export interface Connection {
	id: string;
	name: string;
	type: "gemini" | "ollama" | "openai";
	category: "local" | "cloud";
	baseUrl: string;
	enabled: boolean;
}

export interface ModelOptions {
	label?: string;
	context?: number;
	vision?: boolean;
	json?: boolean;
	stream?: boolean;
}

type ModelRow = { id: string; connection_id: string; remote_id: string; manual: number; config: string };

function model(row: ModelRow) {
	return {
		id: row.id,
		connectionId: row.connection_id,
		remoteId: row.remote_id,
		manual: Boolean(row.manual),
		options: JSON.parse(row.config) as ModelOptions,
	};
}

// Keep existing chat history and browser selections valid for both original connections.
function stableId(connectionId: string, remoteId: string) {
	if (connectionId === "gemini") return remoteId;
	if (connectionId === "ollama") return "ollama/" + remoteId;
	return "prm:" + randomUUID();
}

export function connectionRepository(db: SqliteDatabase) {
	function save(connection: Connection, secret?: string) {
		db.run(
			"INSERT INTO ai_connections(id,config,secret) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,secret=COALESCE(?,ai_connections.secret)",
			connection.id, JSON.stringify(connection), secret ?? "", secret ?? null,
		);
	}

	function list() {
		return db.all<{config: string; keyed: number}>("SELECT config, length(secret)>0 AS keyed FROM ai_connections ORDER BY rowid")
			.map(row => ({ ...JSON.parse(row.config) as Connection, keyed: Boolean(row.keyed) }));
	}

	function models(connectionId: string) {
		return db.all<ModelRow>("SELECT * FROM ai_provider_models WHERE connection_id=? ORDER BY rowid", connectionId).map(model);
	}

	function lookup(id: string) {
		const row = db.get<ModelRow>("SELECT * FROM ai_provider_models WHERE id=?", id);
		return row && model(row);
	}

	function register(connectionId: string, remoteId: string, manual = false) {
		db.run("INSERT INTO ai_provider_models(id,connection_id,remote_id,manual) VALUES(?,?,?,?) ON CONFLICT(connection_id,remote_id) DO UPDATE SET manual=MAX(manual,excluded.manual)",
			stableId(connectionId, remoteId), connectionId, remoteId, Number(manual));
	}

	function seed(preferred: unknown) {
		if (db.get("SELECT 1 FROM schema_meta WHERE key='ai_connections_initialized'")) return;
		db.transaction(() => {
			save({ id: "gemini", name: "Gemini", type: "gemini", category: "cloud", baseUrl: "", enabled: true });
			save({ id: "ollama", name: "Ollama", type: "ollama", category: "local", baseUrl: defaultOllamaEndpoint, enabled: true });
			if (typeof preferred === "string" && preferred.startsWith("ollama/")) register("ollama", preferred.slice(7));
			db.run("INSERT INTO schema_meta(key,value_json) VALUES('ai_connections_initialized','true')");
		});
	}

	function reconcile(connectionId: string, names: string[]) {
		const known = new Set(models(connectionId).map(item => item.remoteId));
		const missing = names.filter(name => !known.has(name));
		if (missing.length) db.transaction(() => {
			for (const name of missing) register(connectionId, name);
		});
		return models(connectionId);
	}

	function owner(id: string) {
		const connectionId = lookup(id)?.connectionId ??
			(id.startsWith("ollama/") ? "ollama" : id.startsWith("prm:") ? null : "gemini");
		return list().find(item => item.id === connectionId);
	}

	return {
		save, list, models, lookup, register, seed, reconcile, owner,
		key: (id: string) => db.get<{secret: string}>("SELECT secret FROM ai_connections WHERE id=?", id)?.secret || "",
		remove: (id: string) => db.run("DELETE FROM ai_connections WHERE id=?", id),
		setOptions: (id: string, options: ModelOptions) => db.run("UPDATE ai_provider_models SET config=? WHERE id=?", JSON.stringify(options), id),
		forget: (id: string) => db.run("UPDATE ai_provider_models SET manual=0 WHERE id=?", id),
	};
}
