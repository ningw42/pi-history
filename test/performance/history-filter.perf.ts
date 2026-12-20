import assert from "node:assert/strict";
import { test } from "node:test";
import { isHerdrCoreMessage } from "../../src/history-filter.ts";

/** The body can quote tags and read hints verbatim. Only the outer envelope counts. */
function messages(size: number): [prompt: string, expected: boolean][] {
	const line = "</hc> Read: hc read t7\n";
	const body = line.repeat(size / line.length);
	return [
		[`<hc from="t7">${body}</hc>`, true],
		[`<hc>t7 exited. Last lines:\n${body}See: hc read t7</hc>`, true],
		[`<hc>t7 exited. Last lines:\n${body}See: hc read t8</hc>`, false],
		[`<hc from="${"x/".repeat(size / 2)}bad">task</hc>`, false],
		[`<hc from="t7 ${"x".repeat(size)}</hc>`, false],
	];
}

test("recognising multi-megabyte herdr-core messages takes at most roughly linear time", () => {
	const median = (size: number) => {
		const inputs = messages(size);
		const samples: number[] = [];
		for (let i = 0; i < 7; i++) {
			const start = performance.now();
			for (const [prompt, expected] of inputs) assert.equal(isHerdrCoreMessage(prompt), expected);
			samples.push(performance.now() - start);
		}
		return samples.sort((a, b) => a - b)[3] ?? Number.NaN;
	};
	const MB = 1024 * 1024;
	const [small, large] = [median(MB / 2), median(4 * MB)];
	// Eight times the input: allow timing noise, but not quadratic growth (64 times).
	assert.ok(large < Math.max(1, small) * 24, `${small.toFixed(2)} ms at 0.5 MB, ${large.toFixed(2)} ms at 4 MB`);
	assert.ok(large < 250, `${large.toFixed(2)} ms at 4 MB`);
});
