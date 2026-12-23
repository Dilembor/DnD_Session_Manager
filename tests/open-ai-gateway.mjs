import assert from "node:assert/strict";
import { createOpenAiGateway } from "../server/modules/ai/infrastructure/openAiGateway.ts";

export async function testOpenAiGateway() {
	const modelName = "org/модель";
	const input = { modelName, userPrompt: "Привіт", useJsonResponse: true };
	const api = createOpenAiGateway("http://localhost:1234/v1/", "secret", async (url, options) => {
		assert.equal(options.headers.Authorization, "Bearer secret");
		assert.equal(options.redirect, "error");
		if (options.method === "GET") {
			assert.equal(url, "http://localhost:1234/v1/models");
			return Response.json({ data: [
				{ id: modelName }, { id: modelName },
				{ id: "text-embedding-nomic-embed-text-v1.5" },
				{ id: "org/vector", type: "embeddings" },
			] });
		}
		assert.equal(url, "http://localhost:1234/v1/chat/completions");
		const body = JSON.parse(options.body);
		assert.equal(body.model, modelName);
		assert.equal(body.response_format.type, "json_object");
		assert.equal(body.messages[0].content, input.userPrompt);
		return Response.json({ choices: [{ message: { content: "{}" } }] });
	});
	assert.deepEqual(await api.listModels(), [modelName]);
	assert.equal(await api.generateText(input), "{}");
	const formats = [];
	const lmStudio = createOpenAiGateway("http://localhost:1234/v1", "", async (url, options) => {
		assert.equal(url, "http://localhost:1234/v1/chat/completions");
		const body = JSON.parse(options.body);
		assert.equal(body.model, modelName);
		formats.push(body.response_format.type);
		if (formats.length === 1) {
			return Response.json({ error: "'response_format.type' must be 'json_schema' or 'text'" }, { status: 400 });
		}
		assert.equal(body.response_format.json_schema.schema.type, "object");
		return Response.json({ choices: [{ message: { content: "{}" } }] });
	});
	assert.equal(await lmStudio.generateText(input), "{}");
	assert.deepEqual(formats, ["json_object", "json_schema"]);

	const chunks = [];
	const stream = { modelName, userPrompt: "Тест", onChunk: (delta, full) => chunks.push([delta, full]) };
	const event = (content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\r\n\r\n";
	const serve = (payload) => createOpenAiGateway("http://localhost/v1", "", async (_, options) => {
		options.signal.throwIfAborted();
		assert.equal(options.headers.Authorization, undefined);
		return new Response(new ReadableStream({
			start(controller) {
				for (const byte of Buffer.from(payload)) controller.enqueue(Uint8Array.of(byte));
				controller.close();
			},
		}));
	});
	const server = serve(event("Ки") + event("їв") + "data: [DONE]\n\n");
	assert.equal(await server.generateTextStream(stream), "Київ");
	assert.deepEqual(chunks, [["Ки", "Ки"], ["їв", "Київ"]]);
	await assert.rejects(serve(event("частина")).generateText(stream), /Incomplete/);
	await assert.rejects(server.generateText({ ...stream, signal: AbortSignal.abort() }), { name: "AbortError" });
}
