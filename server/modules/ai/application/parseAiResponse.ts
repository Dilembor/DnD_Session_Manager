export function stripOuterJsonFence(text: unknown): string {
	const trimmed = String(text || "").trim();
	const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
	return match ? match[1].trim() : trimmed;
}

interface JsonObjectScanState {
	depth: number;
	inString: boolean;
	escaped: boolean;
}

function createJsonObjectScanState(): JsonObjectScanState {
	return {
		depth: 0,
		inString: false,
		escaped: false,
	};
}

function advanceJsonStringState(state: JsonObjectScanState, char: string): void {
	if (state.escaped) {
		state.escaped = false;
		return;
	}
	if (char === "\\") {
		state.escaped = true;
		return;
	}
	if (char === '"') state.inString = false;
}

function advanceJsonStructureState(
	state: JsonObjectScanState,
	char: string,
): boolean {
	if (char === '"') {
		state.inString = true;
		return false;
	}
	if (char === "{") {
		state.depth += 1;
		return false;
	}
	if (char !== "}") return false;
	state.depth -= 1;
	return state.depth === 0;
}

function isJsonObjectEnd(state: JsonObjectScanState, char: string): boolean {
	if (state.inString) {
		advanceJsonStringState(state, char);
		return false;
	}
	return advanceJsonStructureState(state, char);
}

function findJsonObjectEnd(source: string, firstBrace: number): number {
	const state = createJsonObjectScanState();
	for (let index = firstBrace; index < source.length; index += 1) {
		if (isJsonObjectEnd(state, source[index])) return index;
	}
	return -1;
}

export function extractFirstJsonObject(text: unknown): string {
	const source = stripOuterJsonFence(text);
	const firstBrace = source.indexOf("{");
	if (firstBrace === -1) return source.trim();
	const lastBrace = findJsonObjectEnd(source, firstBrace);
	if (lastBrace === -1) return source.trim();
	return source.slice(firstBrace, lastBrace + 1).trim();
}

function normalizeEscapedNewLinesInObject(
	value: Record<string, unknown>,
): Record<string, unknown> {
	const normalized: Record<string, unknown> = {};
	for (const key in value) {
		normalized[key] = normalizeEscapedNewLines(value[key]);
	}
	return normalized;
}

function normalizeNonStringEscapedNewLines(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(normalizeEscapedNewLines);
	if (!value) return value;
	if (typeof value !== "object") return value;
	return normalizeEscapedNewLinesInObject(value as Record<string, unknown>);
}

export function normalizeEscapedNewLines(value: unknown): unknown {
	if (typeof value === "string") return value.replace(/\\n/g, "\n");
	return normalizeNonStringEscapedNewLines(value);
}

function normalizeRawAiText(text: unknown): string {
	return String(text || "").replace(/\\n/g, "\n");
}

function parseStructuredAiResponse(text: unknown): unknown {
	return normalizeEscapedNewLines(JSON.parse(extractFirstJsonObject(text)));
}

function createInvalidAiResponse(text: unknown) {
	return {
		error: "AI returned invalid JSON. Try again.",
		raw_response: normalizeRawAiText(text),
	};
}

export function parseAiResponseText({
	text,
	shouldParse,
	onParseError = console.error,
}: {
	text: unknown;
	shouldParse?: boolean;
	onParseError?: (...args: unknown[]) => void;
}) {
	if (!shouldParse) return normalizeRawAiText(text);
	try {
		return parseStructuredAiResponse(text);
	} catch (error) {
		onParseError("Failed to parse AI response as JSON:", text, error);
		return createInvalidAiResponse(text);
	}
}
