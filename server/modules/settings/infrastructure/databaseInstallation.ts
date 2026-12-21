import fs from "node:fs/promises";
import path from "node:path";
import { createScriptDatabaseUpdateRunner } from "./scriptDatabaseUpdateRunner.ts";

const requiredFiles = [
	"bestiary/all.json", "bestiary/legendarygroups.json", "spells/all.json",
	"conditions.json", "diseases.json", "senses.json", "skills.json",
	"sources.json", "variantrules.json",
];

export function createDatabaseInstallation(rootDir: string) {
	const directory = path.join(rootDir, "database");
	const marker = path.join(directory, ".initialized");
	const run = createScriptDatabaseUpdateRunner({ rootDir });

	async function readSources() {
		await Promise.all(requiredFiles.map(async (file) => {
			const stat = await fs.stat(path.join(directory, file));
			if (!stat.isFile() || !stat.size) throw new Error("Missing " + file);
		}));
		const sources = JSON.parse(await fs.readFile(path.join(directory, "sources.json"), "utf8"));
		if (!Array.isArray(sources)) throw new Error("Invalid sources.json");
		return sources;
	}

	return {
		async installedSources() {
			try {
				await fs.access(marker);
				await fs.access(path.join(directory, "bestiary/tokens"));
				return await readSources();
			} catch {
				return null;
			}
		},
		async runStep(options: NonNullable<Parameters<typeof run>[0]>) {
			if (options.stepId === "database:update") await fs.rm(marker, { force: true });
			const result = await run(options);
			if (options.stepId === "database:download-tokens") {
				const tokens = await fs.readdir(path.join(directory, "bestiary/tokens"));
				if (!tokens.length) throw new Error("No Bestiary tokens downloaded");
				await readSources();
				await fs.writeFile(marker, "1");
			}
			return result;
		},
	};
}
