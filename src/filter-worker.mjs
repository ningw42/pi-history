import { parentPort, workerData as patterns } from "node:worker_threads";

const matches = (text) => patterns.some((pattern) => pattern.test(text));

// A chunk boundary can split a match or even a surrogate pair. Only test complete prompts.
let pending = "";
parentPort.on("message", (message) => {
	if ("texts" in message) {
		parentPort.postMessage({ excluded: message.texts.map(matches) });
		return;
	}
	pending += message.chunk;
	if (!message.last) {
		parentPort.postMessage({ ready: true });
		return;
	}
	parentPort.postMessage({ excluded: [matches(pending)] });
	pending = "";
});
