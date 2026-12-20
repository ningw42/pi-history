import { parentPort, workerData } from "node:worker_threads";
import { matchesRules } from "./history-filter.ts";

// A string continues an oversized prompt. A batch completes it, even when a chunk
// boundary splits a surrogate pair or a match spans the whole prompt.
let prefix = "";
parentPort?.on("message", (message: string | string[]) => {
	if (typeof message === "string") {
		prefix += message;
		parentPort?.postMessage(null);
		return;
	}
	if (prefix) {
		message[0] = prefix + message[0];
		prefix = "";
	}
	parentPort?.postMessage(message.map((text) => matchesRules(workerData, text)));
});
