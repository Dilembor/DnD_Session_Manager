import { execFile } from "node:child_process";
import path from "node:path";

// Windows DPAPI binds the account to the current OS user. Only base64 travels
// over anonymous pipes. Never put tokens into the command line or error logs.
function transform(action: "Protect" | "Unprotect", input: string): Promise<string> {
	const executable = path.join(
		process.env.SystemRoot || "C:\\Windows",
		"System32",
		"WindowsPowerShell",
		"v1.0",
		"powershell.exe",
	);
	const script = [
		"$ErrorActionPreference = 'Stop'",
		"Add-Type -AssemblyName System.Security",
		"$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())",
		"$result = [Security.Cryptography.ProtectedData]::" +
			action +
			"($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)",
		"[Console]::Out.Write([Convert]::ToBase64String($result))",
	].join("; ");
	return new Promise((resolve, reject) => {
		const failed = () => reject(new Error("Windows could not access Google Drive credentials."));
		const child = execFile(
			executable,
			["-NoProfile", "-NonInteractive", "-Command", script],
			{ windowsHide: true, timeout: 15000, encoding: "utf8" },
			(error, output) => {
				if (error || !output) failed();
				else resolve(output.trim());
			},
		);
		child.stdin?.on("error", failed);
		child.stdin?.end(input);
	});
}

export function createAccountProtection() {
	let cache: { encrypted: string; plain: string } | undefined;
	return {
		async encode(plain: string) {
			if (process.platform !== "win32" || plain === "{}") {
				cache = undefined;
				return plain;
			}
			if (cache?.plain === plain) return cache.encrypted;
			const dpapi = await transform("Protect", Buffer.from(plain).toString("base64"));
			const encrypted = JSON.stringify({ dpapi });
			cache = { encrypted, plain };
			return encrypted;
		},
		async decode(encrypted: string) {
			if (cache?.encrypted === encrypted) return cache.plain;
			const { dpapi } = JSON.parse(encrypted);
			// Legacy JSON is upgraded at the next successful account write.
			if (typeof dpapi !== "string") return encrypted;
			if (process.platform !== "win32") throw Error("Reconnect Google Drive on this device.");
			const plain = Buffer.from(await transform("Unprotect", dpapi), "base64").toString("utf8");
			cache = { encrypted, plain };
			return plain;
		},
	};
}
