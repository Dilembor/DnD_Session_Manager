export interface EnvFileSystem {
	readFile(filePath: string, encoding: BufferEncoding): Promise<string>;
	writeFile(
		filePath: string,
		content: string,
		encoding: BufferEncoding,
	): Promise<void>;
}

export function updateEnvValue(
	envText: string,
	key: string,
	value: string,
): string {
	const line = `${key}=${value}`;
	const eol = envText.includes("\r\n") ? "\r\n" : "\n";
	const matcher = new RegExp(`^${key}=.*$`, "m");
	if (matcher.test(envText)) return envText.replace(matcher, line);
	const suffix = envText && !envText.endsWith("\n") ? eol : "";
	return `${envText}${suffix}${line}${eol}`;
}

export function createEnvApiKeyStore({
	filePath,
	fileSystem,
	environment,
}: {
	filePath: string;
	fileSystem: EnvFileSystem;
	environment: Record<string, string | undefined>;
}) {
	return {
		async save(apiKey: string): Promise<void> {
			let envText = "";
			try {
				envText = await fileSystem.readFile(filePath, "utf8");
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
			}
			await fileSystem.writeFile(
				filePath,
				updateEnvValue(envText, "GEMINI_API_KEY", apiKey),
				"utf8",
			);
			environment.GEMINI_API_KEY = apiKey;
		},
	};
}
