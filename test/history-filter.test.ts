import assert from "node:assert/strict";
import { chmodSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { isHerdrCoreMessage } from "../src/history-filter.ts";
import { skillEnvelope } from "./fixtures/skill-records.ts";
import { type Harness, harnessWithPrompts, Keys, minutesAfterT0, needsPosixPermissions, needsStub, useHarness } from "./harness.ts";

describe("herdr-core messages", () => {
	test("recognises whole tagged reports, including unescaped message bodies", () => {
		for (const prompt of [
			'<hc from="t7">done</hc>',
			'<hc from="t43 review team">first line\nquoted "</hc>" & <more>!</hc>',
			'<hc from="reina/t3z"></hc>',
			'<hc from="relay/ning-pc/t4t neon-lan-review">report</hc>',
		]) {
			assert.ok(isHerdrCoreMessage(prompt), prompt);
		}
	});

	test("keeps quotes, malformed senders and unrelated tags", () => {
		const report = '<hc from="t7">done</hc>';
		for (const prompt of [
			"ordinary prompt",
			`explain ${report}`,
			`${report}?`,
			` ${report}`,
			`${report}\n`,
			'<hc from="t7">unfinished',
			'<hc from="t7" extra="x">hi</hc>',
			'<hc from="t7"</hc>',
			...[
				"", "review", "t", "tz", "t7Z", "t7-1", "t7/", "/t7", "host//t7", "a b/t7", "<x>/t7", 'a"b/t7',
				"t7 ", "t7  name", "t7 name ", "t7 a\nb", "t7 a\rb", 't7 a"b', "t7 <name>",
			].map((from) => `<hc from="${from}">hi</hc>`),
		]) {
			assert.ok(!isHerdrCoreMessage(prompt), JSON.stringify(prompt));
		}
	});

	test("a delegated task may add a single reach attribute with an hc send address", () => {
		assert.ok(isHerdrCoreMessage('<hc from="t3 lead" reach="hc send t3 when done or stuck">review</hc>'));
		assert.ok(isHerdrCoreMessage('<hc from="reina/t3" reach="hc send relay/t2a">review</hc>'));
		assert.ok(isHerdrCoreMessage('<hc from="t7" reach="hc send t7 reply here ">task</hc>'));
		for (const reach of [
			"", "hc read t1", "hc send ", "hc send user", "hc send t7 ", "hc send t7  ", "hc send t7 \t",
			"hc send t7 a\nb", "hc send t7 <x>", 'hc send t7" x="y',
		]) {
			assert.ok(!isHerdrCoreMessage(`<hc from="t1" reach="${reach}">review</hc>`), reach);
		}
	});

	test("a parent notification ends with a read hint for the same terminal", () => {
		for (const prompt of [
			"<hc>t7 exited with code 0. Read: hc read t7</hc>",
			"<hc>t4t tests error. Last lines:\nfailed: </hc>\nSee: hc read t4t</hc>",
			"<hc>relay/host/t3z review blocked. See: hc read relay/host/t3z</hc>",
		]) {
			assert.ok(isHerdrCoreMessage(prompt), prompt);
		}
		for (const prompt of [
			"<hc>hello</hc>",
			"<hc>name blocked. See: hc read name</hc>",
			"<hc>t7 exited</hc>",
			"<hc>t7 explain this command: hc read t7</hc>",
			"<hc>t7 : hc read t7</hc>",
			"<hc>t7 Read: hc read t7</hc>",
			"<hc>t7 xRead: hc read t7</hc>",
			"<hc>t7 fooSee: hc read t7</hc>",
			"<hc>t7 See: hc read t7</hc>",
			"<hc>t7   : hc read t7</hc>",
			"<hc>t7 exited. Read: hc read t70</hc>",
			"<hc>host/t7 exited. Read: hc read t7</hc>",
			"<hc>t7 exited. Read: hc read t7</hc> ",
		]) {
			assert.ok(!isHerdrCoreMessage(prompt), prompt);
		}
	});
});

/** Open history or switch scope, waiting for the new list. */
async function open(h: Harness): Promise<string[]> {
	h.press(Keys.ctrlR);
	await h.loaded();
	return h.modalList();
}

const switchScope = open;

/** Apply a new configuration while browsing, as after dismissing the modal and running /reload. */
async function reloadWithConfig(h: Harness, config: object): Promise<void> {
	h.press(Keys.escape);
	await h.flush();
	h.writeConfig(config);
	await h.start("reload");
}

describe("prompt filters", () => {
	const report = '<hc from="t7">done</hc>';
	const agent = "[agent:reviewer] done";

	for (const config of [{}, { filters: {} }, { filters: { multiplexers: [], patterns: [] } }]) {
		test(`${JSON.stringify(config)} leaves all prompts visible without warning`, async (t) => {
			const h = harnessWithPrompts(t, [report, agent]);
			h.writeConfig(config);
			await h.start();

			assert.deepEqual(await open(h), [`  ${report}`, `› ${agent}`]);
			assert.deepEqual(h.notifications, []);
		});
	}

	test("herdr-core hides reports, tasks and notifications from both scopes without changing the session file", async (t) => {
		const h = useHarness(t, { noSession: true });
		h.writeConfig({ filters: { multiplexers: ["herdr-core"] } });
		const file = h.writeSession({ cwd: h.cwd, prompts: [{ text: report, timestamp: minutesAfterT0(1) }] });
		const original = readFileSync(file, "utf8");
		h.writeSession({
			cwd: h.path("work/other"),
			prompts: [
				{ text: "elsewhere", timestamp: minutesAfterT0(2) },
				{ text: '<hc from="host/t3z">other report</hc>', timestamp: minutesAfterT0(3) },
			],
		});
		await h.start();
		h.livePrompt('<hc from="t3 lead" reach="hc send t3 when done or stuck">task</hc>', minutesAfterT0(4));
		h.livePrompt(`explain ${report}`, minutesAfterT0(5));
		await h.start("new", { liveEntries: [] });
		h.livePrompt("<hc>t3 blocked. See: hc read t3</hc>", minutesAfterT0(6));
		h.livePrompt(agent, minutesAfterT0(7));

		assert.deepEqual(await open(h), [`  explain ${report}`, `› ${agent}`]);
		assert.deepEqual(await switchScope(h), ["  elsewhere", `  explain ${report}`, `› ${agent}`]);
		assert.deepEqual(h.notifications, []);
		assert.equal(readFileSync(file, "utf8"), original);
	});

	test("patterns see restored commands and arguments, not the expanded skill body", async (t) => {
		const h = harnessWithPrompts(t, [
			report,
			skillEnvelope({ name: "close-code-review", args: "go" }),
			skillEnvelope({ body: "hidden instructions", args: "go" }),
			skillEnvelope({ args: "hidden instructions" }),
		]);
		h.writeConfig({ filters: { patterns: ["^/skill:close-code-review\\b", "hidden instructions"] } });
		await h.start();

		assert.deepEqual(await open(h), [`  ${report}`, "› /skill:code-review go"]);
		assert.deepEqual(h.notifications, []);
	});

	test("patterns see a multi-megabyte prompt as one string, including characters across chunk boundaries", async (t) => {
		const h = harnessWithPrompts(t, ["older", "a".repeat(2 * 1024 * 1024 - 1) + "🚀done", "newer"]);
		h.writeConfig({ filters: { patterns: ["^a+🚀done$"] } });
		await h.start();

		assert.deepEqual(await open(h), ["  older", "› newer"]);
	});

	test("/reload filters the live session in both directions and an empty repo can still switch scope", async (t) => {
		const h = useHarness(t);
		h.writeSession({ cwd: h.path("work/other"), prompts: [{ text: "elsewhere", timestamp: minutesAfterT0(1) }] });
		await h.start();
		h.livePrompt(agent, minutesAfterT0(2));
		assert.deepEqual(await open(h), [`› ${agent}`]);

		await reloadWithConfig(h, { filters: { patterns: ["^\\[agent:"] } });
		assert.deepEqual(await open(h), ["No history yet"]);
		assert.deepEqual(await switchScope(h), ["› elsewhere"]);

		await reloadWithConfig(h, {});
		assert.deepEqual(await open(h), [`› ${agent}`]);
	});

	test("/reload re-filters cached files and ended ephemeral sessions without losing excluded prompts", needsPosixPermissions, async (t) => {
		const h = useHarness(t, { noSession: true });
		const file = h.writeSession({
			cwd: h.cwd,
			prompts: [
				{ text: "from disk", timestamp: minutesAfterT0(1) },
				{ text: report, timestamp: minutesAfterT0(2) },
			],
		});
		const enabled = { filters: { multiplexers: ["herdr-core"], patterns: ["^\\[agent:"] } };
		h.writeConfig(enabled);
		await h.start();
		h.livePrompt(agent, minutesAfterT0(3));
		await h.start("new", { liveEntries: [] });
		assert.deepEqual(await open(h), ["› from disk"]);

		// Neither a fresh read nor the live session can supply the hidden prompts now.
		chmodSync(file, 0);
		try {
			await reloadWithConfig(h, {});
			assert.deepEqual(await open(h), ["  from disk", `  ${report}`, `› ${agent}`]);

			await reloadWithConfig(h, enabled);
			assert.deepEqual(await open(h), ["› from disk"]);
		} finally {
			chmodSync(file, 0o600);
		}
	});

	for (const filters of [null, false, "herdr-core", []]) {
		test(`filters set to ${JSON.stringify(filters)} warns and leaves the record limit intact`, async (t) => {
			const h = harnessWithPrompts(t, ["older", report, agent]);
			h.writeConfig({ recordLimit: 2, filters });
			await h.start();

			assert.deepEqual(await open(h), [`  ${report}`, `› ${agent}`]);
			assert.equal(h.notifications.length, 1);
			assert.match(h.notifications[0]?.message ?? "", /"filters" must be a JSON object/);
		});
	}

	test("reports bad entries by index alongside other settings, keeping the valid rules", async (t) => {
		const h = harnessWithPrompts(t, [report, agent, "human", "[loop build]", "[agent:implementer] ready"]);
		h.writeConfig({
			recordLimit: 0,
			filters: {
				multiplexers: ["rex", "herdr-core", 1, "herdr"],
				patterns: [false, "^\\[agent:(reviewer|implementer)\\b", "", "(", "^\\[loop "],
			},
		});
		await h.start();

		assert.deepEqual(await open(h), ["› human"]);
		assert.equal(h.notifications.length, 1);
		assert.equal(h.notifications[0]?.type, "warning");
		const message = h.notifications[0]?.message ?? "";
		assert.match(message, /"recordLimit" must be a positive integer/);
		for (const index of [0, 2, 3]) {
			assert.ok(message.includes(`"filters.multiplexers[${index}]" must be "herdr-core", ignored`), message);
		}
		for (const index of [0, 2]) {
			assert.ok(message.includes(`"filters.patterns[${index}]" must be a non-empty string, ignored`), message);
		}
		assert.match(message, /"filters.patterns\[3\]" .*Invalid regular expression.*Unterminated group.*ignored/);
	});

	for (const [key, filters, kept] of [
		["multiplexers", { multiplexers: "herdr-core", patterns: ["^\\[agent:"] }, report],
		["patterns", { multiplexers: ["herdr-core"], patterns: null }, agent],
	] as const) {
		test(`a non-array filters.${key} leaves the other list active`, async (t) => {
			const h = harnessWithPrompts(t, [report, agent]);
			h.writeConfig({ filters });
			await h.start();

			assert.deepEqual(await open(h), [`› ${kept}`]);
			assert.deepEqual(h.notifications, [
				{
					message: `pi-history: invalid settings in ${h.configPath}: "filters.${key}" must be an array, using [].`,
					type: "warning",
				},
			]);
		});
	}

	test("warns about unknown nested settings only when new, changed or reintroduced", async (t) => {
		const h = harnessWithPrompts(t, [report, agent]);
		const filters = { multiplexer: "herdr-core", patterns: ["^\\[agent:"] };
		h.writeConfig({ filters: { pattern: [] } });
		await h.start();
		await h.start("reload");
		assert.equal(h.notifications.length, 1);

		h.writeConfig({ filters });
		await h.start("resume");
		assert.equal(h.notifications.length, 2);
		assert.match(h.notifications[1]?.message ?? "", /"filters\.multiplexer" is not a setting, ignored/);

		h.writeConfig({ filters: {} });
		await h.start("fork");
		h.writeConfig({ filters });
		await h.start("new");
		assert.equal(h.notifications.length, 3);
		assert.deepEqual(h.notifications[2], h.notifications[1]);
		assert.deepEqual(await open(h), [`› ${report}`]);
	});

	test("the union of presets and patterns is excluded before the record limit and matcher", needsStub, async (t) => {
		const notices = Array.from({ length: 2500 }, (_, i) => `[loop build] check ${i}`);
		const h = harnessWithPrompts(t, ["older", "one", "two", ...notices, "one", report, agent]);
		h.writeConfig({
			recordLimit: 2,
			filters: {
				multiplexers: ["herdr-core", "herdr-core"],
				patterns: ["^\\[agent:", "^\\[loop ", "^\\[agent:"],
			},
		});
		await h.start();

		assert.deepEqual(h.notifications, []);
		assert.deepEqual(await open(h), ["  two", "› one"]);
		h.type("o");
		await h.waitFor(() => h.matcherCalls().length > 0, "the matcher to start");
		assert.deepEqual(h.matcherCalls()[0]?.input, ["one", "two"]);
	});
});
