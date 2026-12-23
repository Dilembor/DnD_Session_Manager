import { lookupSource } from "../../../shared/lib/index.js";

const overrides = new Map([["MISMV1", "MisMV1"], ["TFTYP", "TftYP"]]);

function removeLatinDiacritics(value: string): string {
	let isLatinBase = false;
	let result = "";
	for (const character of value.normalize("NFD")) {
		if (/[\u0300-\u036f]/.test(character)) {
			if (!isLatinBase) result += character;
			continue;
		}
		result += character;
		isLatinBase = /\p{Script=Latin}/u.test(character);
	}
	return result.normalize("NFC");
}

export function getBestiaryTokenName(value: unknown): string {
	return removeLatinDiacritics(
		String(value || "")
			.trim()
			.replace(/Æ/g, "AE")
			.replace(/æ/g, "ae"),
	)
		.replace(/"/g, "")
		.trim();
}

export function getBestiaryTokenSource(value: unknown): string {
	const source = String(value || "").trim();
	return overrides.get(source.toUpperCase()) || lookupSource(source)?.source || source;
}
