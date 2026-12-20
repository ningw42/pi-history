export const MULTIPLEXER_PRESETS = ["herdr-core"] as const;
export type MultiplexerPreset = (typeof MULTIPLEXER_PRESETS)[number];

export interface FilterConfig {
	multiplexers: MultiplexerPreset[];
	patterns: string[];
}

/** Presets run locally; custom patterns run in a worker so a slow match can't block input. */
export interface PromptFilter {
	readonly preset?: (text: string) => boolean;
	readonly patterns: readonly RegExp[];
}

/** Compile the validated rules once per session. */
export function createPromptFilter({ multiplexers, patterns }: FilterConfig): PromptFilter | undefined {
	const preset = multiplexers.includes("herdr-core") ? isHerdrCoreMessage : undefined;
	if (!preset && patterns.length === 0) return undefined;
	return { preset, patterns: patterns.map((source) => new RegExp(source)) };
}

const NOTE = "<hc>";
const FROM = '<hc from="';
const REACH = '" reach="hc send ';
const CLOSING_TAG = "</hc>";

/**
 * hc doesn't escape message bodies (even </hc> can occur inside). Check the opening tag
 * and the very end only, so the work doesn't grow with the size of a report.
 */
export function isHerdrCoreMessage(text: string): boolean {
	if (!text.startsWith("<hc") || !text.endsWith(CLOSING_TAG)) return false;
	if (text.startsWith(NOTE)) return isParentNotification(text);
	if (!text.startsWith(FROM)) return false;
	const fromEnd = text.indexOf('"', FROM.length);
	if (fromEnd === -1 || !isAddressWithSuffix(text.slice(FROM.length, fromEnd), "from")) return false;
	if (text.startsWith('">', fromEnd)) return true;
	if (!text.startsWith(REACH, fromEnd)) return false;
	const start = fromEnd + REACH.length;
	const end = text.indexOf('"', start);
	return end !== -1 && text.startsWith('">', end) && isAddressWithSuffix(text.slice(start, end), "reach");
}

/** An automatic note gives the child's address twice, around a non-empty event. */
function isParentNotification(text: string): boolean {
	const space = text.indexOf(" ", NOTE.length);
	if (space === -1) return false;
	const address = text.slice(NOTE.length, space);
	const hint = `: hc read ${address}${CLOSING_TAG}`;
	if (!isTerminalAddress(address) || !text.endsWith(hint)) return false;
	const note = text.slice(space + 1, -hint.length);
	for (const marker of ["Read", "See"]) {
		if (!note.endsWith(marker)) continue;
		const event = note.slice(0, -marker.length);
		return /\s$/.test(event) && event.trim() !== "";
	}
	return false;
}

/** The from address may carry a terminal name, the reply address a hint about when to send. */
function isAddressWithSuffix(value: string, attribute: "from" | "reach"): boolean {
	const space = value.indexOf(" ");
	if (space === -1) return isTerminalAddress(value);
	const suffix = value.slice(space + 1);
	// The terminal name in from must be unpadded. A reach hint is free text, so
	// surrounding whitespace is fine as long as there is an actual hint.
	const trimmed = suffix.trim();
	if (!trimmed || (attribute === "from" && trimmed !== suffix)) return false;
	if (/[\r\n\u2028\u2029'<>]/.test(suffix)) return false;
	return isTerminalAddress(value.slice(0, space));
}

/** A local terminal id, optionally qualified by one or more machine names. */
function isTerminalAddress(address: string): boolean {
	if (address.startsWith("/") || address.includes("//") || /[\s"'<>]/.test(address)) return false;
	return /^t[0-9][a-z0-9]*$/.test(address.slice(address.lastIndexOf("/") + 1));
}
