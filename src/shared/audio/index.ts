import { clicks, sampleRate, synthesize } from "./clicks.ts";

const [dense, soft, deep, light, on, off] = clicks;
type Voice = (typeof clicks)[number];
const key = "prm.ui-sounds.v1";
const defaults = { enabled: true, volume: 36 };
type Preferences = typeof defaults;

function restore(): Preferences {
	try {
		const value = JSON.parse(localStorage.getItem(key) ?? "null");
		return {
			enabled: value?.enabled !== false,
			volume: Number.isInteger(value?.volume) && value.volume >= 0 && value.volume <= 100
				? value.volume : defaults.volume,
		};
	} catch {
		return defaults;
	}
}

let preferences = restore();
export function getSoundPreferences() {
	return preferences;
}

export function setSoundPreferences(next: Preferences) {
	const enabling = !preferences.enabled && next.enabled;
	preferences = next;
	if (enabling) previewClick(on);
	try {
		localStorage.setItem(key, JSON.stringify(next));
	} catch {
		// Keep the in-memory preference when storage is unavailable.
	}
}

let context: AudioContext | undefined;
const buffers = new Map<Voice, AudioBuffer>();

export function previewClick(voice: Voice = dense) {
	if (!preferences.enabled || !preferences.volume || !window.AudioContext) return;
	try {
		const ctx = context ??= new AudioContext({ latencyHint: "interactive" });
		if (ctx.state !== "running") void ctx.resume().catch(() => {});
		let buffer = buffers.get(voice);
		if (!buffer) {
			const samples = synthesize(voice);
			buffer = ctx.createBuffer(1, samples.length, sampleRate);
			buffer.getChannelData(0).set(samples);
			buffers.set(voice, buffer);
		}
		const source = ctx.createBufferSource();
		source.buffer = buffer;
		const gain = ctx.createGain();
		gain.gain.value = preferences.volume / 100;
		source.connect(gain).connect(ctx.destination);
		source.start();
	} catch {
		// Audio is optional on devices without a working output.
	}
}

function voiceFor(target: Element) {
	const control = target.closest(
		"button, a[href], input, label, [role=button], [role=tab], [role=switch], [role=checkbox], [role=option]",
	);
	if (!control || control.matches(":disabled, [aria-disabled=true], [data-sound=none]")) return;
	// A label forwards activation to its input, which already has the new state.
	if (control instanceof HTMLLabelElement) return;
	if (control instanceof HTMLInputElement) {
		if (control.type === "checkbox" && control.closest(".Switch, [role=switch]")) {
			return control.checked ? on : off;
		}
		if (control.matches("[type=checkbox], [type=radio]")) return light;
		if (control.type === "submit") return deep;
		if (control.type === "button") return dense;
		return;
	}
	if (control.matches("[role=switch]")) return control.getAttribute("aria-checked") === "true" ? off : on;
	if (control.matches("[role=checkbox], [role=option]")) return light;
	if (control.matches("[aria-selected=true][role=tab]")) return;
	if (control.matches("[role=tab], a[href], .Sidebar__link, .ImageGallery__tabButton, .ImageTargetSettings__tabBtn")) return soft;
	if (control.matches("[data-sound=confirm], [type=submit]")) return deep;
	return dense;
}

export function installInterfaceSounds() {
	function handleClick(event: MouseEvent) {
		if (!event.isTrusted || !(event.target instanceof Element)) return;
		const voice = voiceFor(event.target);
		if (voice) previewClick(voice);
	}
	document.addEventListener("click", handleClick, true);
	return () => document.removeEventListener("click", handleClick, true);
}
