import storage from "../../../storage.ts";
import { listAvailableModels } from "../../../aiService.ts";
import { registry } from "../infrastructure/providerRegistry.ts";
import { createLibrary, modelDirectory } from "../infrastructure/modelLibrary.ts";
import { libraryError } from "../infrastructure/huggingFace.ts";
import { importOllamaFile } from "../infrastructure/ollamaImport.ts";
import { createDownloadQueue } from "./downloadQueue.ts";
import { checkModel, ollamaAddress } from "./connectionCommands.ts";

function initializeLibrary() {
	const library = createLibrary(storage.getDb(), modelDirectory(storage.DATA_DIR));
	const queue = createDownloadQueue(library);
	queue.restore();
	const imports = new Set<string>();

	async function link(id: string, modelId: string, method: "manual" | "ollama" = "manual") {
		const file = library.get(id);
		if (!await library.valid(file)) libraryError("File not found.", 404);
		const { repo } = await registry();
		const connection = repo.owner(modelId);
		if (!connection?.enabled || connection.type === "gemini") libraryError("Invalid connection settings.");
		const catalog = await listAvailableModels({ connectionId: connection.id });
		if (!catalog.models.some(item => item.name === modelId)) libraryError("Selected model unavailable. Refresh the model list.");
		if (repo.lookup(modelId)?.manual) await checkModel(modelId);
		await library.link(id, modelId, method);
	}

	async function transfer(id: string, connectionId: string, tag: string, signal: AbortSignal) {
		const file = library.get(id);
		if (!await library.valid(file)) libraryError("File not found.", 404);
		const endpoint = await ollamaAddress(connectionId);
		if (imports.has(endpoint)) libraryError("An import is already in progress.");
		imports.add(endpoint);
		try {
			const name = await importOllamaFile(file, endpoint, tag, signal);
			await listAvailableModels({ connectionId });
			const { repo } = await registry();
			const model = repo.models(connectionId).find(item => item.remoteId === name || item.remoteId === tag);
			if (!model) libraryError("Refresh the model list and link the imported model.");
			await link(id, model.id, "ollama");
		} finally { imports.delete(endpoint); }
	}
	return { library, queue, link, transfer };
}

let instance: ReturnType<typeof initializeLibrary> | undefined;

export function modelLibrary() {
	return instance ??= initializeLibrary();
}
