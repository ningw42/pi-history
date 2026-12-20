import assert from "node:assert/strict";
import { join, sep } from "node:path";
import { describe, test } from "node:test";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
	type Harness,
	harnessWithPrompts,
	Keys,
	minutesAfterT0,
	needsStub,
	stripAnsi,
	useHarness,
	userEntry,
} from "./harness.ts";

/** Make `dir` the home directory, on every platform. */
function setHome(h: Harness, dir: string): void {
	h.setEnv("HOME", dir);
	h.setEnv("USERPROFILE", dir);
}

/**
 * Press the search key, which opens the modal from the input bar and switches its scope inside it,
 * and wait for the history it shows to load.
 */
async function pressSearchKey(h: Harness): Promise<void> {
	h.press(Keys.ctrlR);
	await h.loaded();
}

describe("the modal's layout", () => {
	test("aligns popup content inside matching gutters, with indicators in the left gutter", async (t) => {
		const h = harnessWithPrompts(t, ["abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ"]);
		await h.start();
		await pressSearchKey(h);

		const lines = h.overlayLines(24);
		assert.equal(lines[1], "│   abcdefghijklmno…   │");
		assert.equal(lines[2], "│ › ABCDEFGHIJKLMNO…   │");
		assert.deepEqual(lines.slice(4, 8), [
			"│   ABCDEFGHIJKLMNOP   │",
			"│   QRSTUVWXYZ         │",
			"│                      │",
			"│                      │",
		]);
		assert.equal(lines[0], "╭── History · repo ────╮");
		assert.ok(lines[3]?.startsWith("├── 2026-11-01"));
		assert.ok(lines.slice(10, -1).every((line) => line.startsWith("│   ") && line.endsWith("   │")));
		assert.equal(lines.at(-1), "╰── ctrl+c cancel ─────╯");
		assert.ok(lines.every((line) => visibleWidth(line) === 24));

		h.type("abcdefghijklmnopq");
		assert.equal(h.overlayLines(24)[9], "│ > cdefghijklmnopq    │");
		assert.ok(h.modalShowsCursor(24));
	});

	test("keeps exact-fit text whole and shrinks both gutters on exceptionally narrow terminals", async (t) => {
		const h = harnessWithPrompts(t, ["abcdefghijklmnop", "abcdefghijklmnopq"]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.overlayLines(24).slice(1, 3), [
			"│   abcdefghijklmnop   │",
			"│ › abcdefghijklmno…   │",
		]);
		h.press(Keys.up);
		assert.deepEqual(h.overlayLines(24).slice(1, 3), [
			"│ › abcdefghijklmnop   │",
			"│   abcdefghijklmno…   │",
		]);
		for (const width of [5, 6, 7, 8, 9, 16, 24, 40, 80]) {
			const lines = h.overlayLines(width);
			assert.ok(lines.every((line) => visibleWidth(line) === width), `${width} columns:\n${lines.join("\n")}`);
		}
	});

	test("title, list with the best candidate at the bottom, last use, preview, query line, key hints", async (t) => {
		const h = useHarness(t);
		setHome(h, h.root);
		h.writeSession({
			cwd: h.cwd,
			prompts: [
				{ text: "older one-liner", timestamp: minutesAfterT0(1) },
				{ text: "fix the flaky test\nthen run the suite", timestamp: minutesAfterT0(2) },
			],
		});
		await h.start();

		await pressSearchKey(h);

		const home = join("work", "project");
		assert.deepEqual(h.overlayLines(40), [
			"╭── History · repo ────────────────────╮",
			"│   older one-liner                    │",
			"│ › fix the flaky test ↵ then run t…   │",
			`├── 2026-11-01 09:02 · …${home} ──┤`,
			"│   fix the flaky test                 │",
			"│   then run the suite                 │",
			"│                                      │",
			"│                                      │",
			"├──────────────────────────────────────┤",
			"│ >                                    │",
			"│   ctrl+r switch to global            │",
			"│   ↑↓ navigate  enter recall          │",
			"╰── escape keep query  ctrl+c cancel ──╯",
		]);
	});
});

describe("the query on exceptionally narrow terminals", () => {
	for (const [width, contentColumn, empty, atStart] of [
		[5, 2, "│   │", "│ a │"],
		[6, 2, "│    │", "│ ab │"],
		[7, 3, "│ >   │", "│ >a  │"],
		[8, 3, "│ >    │", "│ >ab  │"],
	] as const) {
		test(`keeps its gutter, cursor and native editing across resizes at ${width} columns`, async (t) => {
			const h = harnessWithPrompts(t, ["a"], { terminalRows: 200 });
			await h.start();
			await pressSearchKey(h);

			const assertQuery = (text: string, col: number) => {
				const lines = h.overlayLines(width);
				const line = lines.findLastIndex((row) => row.startsWith("├")) + 1;
				assert.equal(lines[line], text);
				assert.deepEqual(h.modalCursor(width), { line, col });
				assert.ok(lines.every((row) => visibleWidth(row) === width), lines.join("\n"));
			};
			for (const key of [Keys.lineStart, Keys.lineEnd]) {
				h.press(key);
				assertQuery(empty, contentColumn);
			}
			const lines = h.overlayLines(width);
			const previewLine = lines.findIndex((line) => line.startsWith("├")) + 1;
			assert.equal(lines[1]?.indexOf("a"), contentColumn);
			assert.equal(lines[previewLine]?.indexOf("a"), contentColumn);

			h.type("abc");
			// Native Input scrolls to the end cursor alone in a one- or two-column window.
			assertQuery(empty, contentColumn);
			assert.equal(h.modalQuery(24), "> abc");
			assert.equal(h.modalCursor(24)?.col, 7);
			h.press(Keys.lineStart);
			assertQuery(atStart, contentColumn);
			assert.equal(h.modalQuery(24), "> abc");
			assert.equal(h.modalCursor(24)?.col, 4);
			h.press(Keys.lineEnd);
			assertQuery(empty, contentColumn);
			h.press(Keys.lineStart);

			// Editing after a narrow render still uses the original native cursor and kill ring.
			assertQuery(atStart, contentColumn);
			h.type("X");
			assert.equal(h.modalQuery(24), "> Xabc");
			assert.equal(h.modalCursor(24)?.col, 5);
			h.press(Keys.lineEnd, Keys.clearLine);
			assertQuery(empty, contentColumn);
			h.modalQuery(24);
			h.press("\x19"); // Ctrl+Y: yank what Ctrl+U deleted, even after another resize.
			assert.equal(h.modalQuery(24), "> Xabc");
			assert.equal(h.modalCursor(24)?.col, 8);
		});
	}
});

describe("list rows", () => {
	test("are each drawn in one colour: matches are not highlighted", needsStub, async (t) => {
		const h = useHarness(t, {
			stubMatcher: { responses: [{ query: "fix", output: ["fix the flaky test", "prefix it"] }] },
		});
		h.writeSession({
			cwd: h.cwd,
			prompts: ["prefix it", "fix the flaky test"].map((text, i) => ({ text, timestamp: minutesAfterT0(i + 1) })),
		});
		await h.start();
		h.type("fix");
		h.press(Keys.ctrlR);
		await h.waitFor(() => h.modalList().join() === "  prefix it,› fix the flaky test", "the results for fix");

		assert.deepEqual(
			h.modalListColours().map((colours) => colours.length),
			[1, 1],
		);
	});
});

describe("a resized terminal", () => {
	test("re-renders the modal to fit, keeping the selection, query line and key hints on screen", async (t) => {
		const h = harnessWithPrompts(
			t,
			Array.from({ length: 20 }, (_, i) => `prompt ${i + 1}\nwith a second line`),
		);
		await h.start();
		await pressSearchKey(h);
		h.press(...Array.from({ length: 14 }, () => Keys.up)); // "prompt 6", the top row of 15

		const shown: Record<number, number> = {};
		for (const [rows, width] of [[40, 100], [24, 60], [15, 30], [13, 24], [40, 80]] as const) {
			h.resize(rows);
			const lines = h.overlayLines(width);
			const where = `${rows} rows, ${width} columns:\n${lines.join("\n")}`;
			// The overlay may take 80% of the terminal's rows; Pi drops its bottom lines beyond that.
			assert.ok(lines.length <= Math.floor(rows * 0.8), where);
			assert.deepEqual(
				lines.map((line) => visibleWidth(line)),
				lines.map(() => width),
				where,
			);
			assert.equal(h.modalQuery(width), ">", where);
			assert.match(h.modalHints(width)[0] ?? "", /^ctrl\+r /, where);
			assert.ok(h.modalList(width).some((row) => row.startsWith("› prompt 6 ↵")), where);
			// "prompt 6", or "prompt 6 …" once the preview is down to one row, or nothing when it has none.
			assert.match(h.modalPreview(width)[0] ?? "", /^(?:prompt 6(?: …)?)?$/, where);
			shown[rows] = h.modalList(width).length;
		}
		assert.ok((shown[40] ?? 0) > (shown[24] ?? 0) && (shown[24] ?? 0) > (shown[15] ?? 0), JSON.stringify(shown));
	});

	test("keeps the query, key hints and selection on screen down to 8 rows, and all of it when it grows again", needsStub, async (t) => {
		const prompts = Array.from({ length: 10 }, (_, i) => `prompt ${i}\nsecond line`);
		const h = harnessWithPrompts(t, prompts, { stubMatcher: { responses: [{ query: "prompt", output: prompts }] } });
		await h.start();
		h.type("prompt");
		h.press(Keys.ctrlR);
		await h.waitFor(() => h.modalList().length === 10, "the results for prompt");
		h.press(Keys.up, Keys.up); // the third best: "prompt 2"

		// With only eight rows there is room for one compact line of hints.
		for (const [rows, width] of [[12, 80], [11, 80], [10, 80], [9, 80], [8, 74], [9, 73], [9, 60], [10, 40], [40, 80]] as const) {
			h.resize(rows);
			const lines = h.overlayLines(width);
			const where = `${rows} rows, ${width} columns:\n${lines.join("\n")}`;
			assert.ok(lines.length <= Math.floor(rows * 0.8), where);
			assert.equal(h.modalQuery(width), "> prompt", where);
			const hints = h.modalHints(width).join("  ");
			assert.match(hints, /^ctrl\+r (switch to )?global {2}↑↓ nav(igate)? {2}enter recall {2}esc(ape)? keep query {2}ctrl\+c cancel$/, where);
			assert.ok(h.modalList(width).includes("› prompt 2 ↵ second line"), where);
		}
		assert.equal(h.modalList().length, 10);
		assert.deepEqual(h.modalPreview(), ["prompt 2", "second line"]);
	});
});

describe("the key hints", () => {
	test("name the next scope, navigation and all three ways to leave history", async (t) => {
		const h = useHarness(t);
		await h.start();
		await pressSearchKey(h);
		assert.match(h.modalHint(100) ?? "", /^╰── ctrl\+r switch to global {2}↑↓ navigate {2}enter recall {2}escape keep query {2}ctrl\+c cancel ─+╯$/);

		await pressSearchKey(h); // inside the modal: switches to global scope

		assert.match(h.modalHint(100) ?? "", /^╰── ctrl\+r switch to repo {2}↑↓ navigate {2}enter recall {2}escape keep query {2}ctrl\+c cancel ─+╯$/);
	});

	test("name the keys Pi's keybindings give confirming, cancelling and navigating", async (t) => {
		const h = useHarness(t, {
			keybindings: {
				"tui.select.confirm": "ctrl+o",
				"tui.select.cancel": ["ctrl+g", "esc"],
				"tui.select.up": "ctrl+k",
				"tui.select.down": "ctrl+j",
			},
		});
		await h.start();
		await pressSearchKey(h);

		assert.match(h.modalHint(120) ?? "", /^╰── ctrl\+r switch to global {2}ctrl\+k\/ctrl\+j navigate {2}ctrl\+o recall {2}esc keep query {2}ctrl\+g cancel ─+╯$/);
	});

	test("leave out a key that Pi's keybindings unbind", async (t) => {
		const h = useHarness(t, { keybindings: { "tui.select.confirm": [], "tui.select.up": [], "tui.select.cancel": [] } });
		await h.start();
		await pressSearchKey(h);

		assert.match(h.modalHint(100) ?? "", /^╰── ctrl\+r switch to global {2}↓ navigate ─+╯$/);
	});

	test("do not offer to keep the query over a multi-line draft", async (t) => {
		const h = useHarness(t);
		await h.start();
		h.press("a", "\n", "b");
		await pressSearchKey(h);

		assert.match(h.modalHints().join("  "), /escape keep draft {2}ctrl\+c cancel$/);
	});

	test("wrap onto rows of their own when the bottom edge is too narrow, keeping every action", async (t) => {
		const h = useHarness(t);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalHints(92), ["ctrl+r switch to global  ↑↓ navigate  enter recall  escape keep query  ctrl+c cancel"]);
		assert.deepEqual(h.modalHints(91), ["ctrl+r switch to global  ↑↓ navigate  enter recall  escape keep query", "ctrl+c cancel"]);
		assert.deepEqual(h.modalHints(60), ["ctrl+r switch to global  ↑↓ navigate  enter recall", "escape keep query  ctrl+c cancel"]);
		assert.deepEqual(h.modalHints(40), ["ctrl+r switch to global", "↑↓ navigate  enter recall", "escape keep query  ctrl+c cancel"]);
		const lines = h.overlayLines(40);
		assert.deepEqual(
			lines.map((line) => visibleWidth(line)),
			lines.map(() => 40),
		);
	});

	test("prioritise the three exits when a short terminal cannot fit all the hints", async (t) => {
		const h = useHarness(t, { terminalRows: 8, keybindings: { "tui.select.cancel": ["ctrl+g", "escape"] } });
		await h.start();
		await pressSearchKey(h);

		assert.ok(h.overlayLines(60).length <= 6); // Pi clips after 80% of eight rows
		assert.deepEqual(h.modalHints(60), ["enter recall  esc keep query  ctrl+g cancel"]);
		assert.ok(h.overlayLines(40).length <= 6);
		assert.deepEqual(h.modalHints(40), ["↵ pick  esc query  ctrl+g cancel"]);
	});

	test("wrap a scope-switch conflict notice and rebound keys whole on a narrow modal", async (t) => {
		const h = useHarness(t, {
			keybindings: { "tui.select.up": "ctrl+r", "tui.select.confirm": "ctrl+o", "tui.select.cancel": "ctrl+g" },
		});
		await h.start();
		await pressSearchKey(h);

		const full = "ctrl+r move selection up (scope switch unavailable)  ctrl+r/↓ navigate  ctrl+o recall  ctrl+g cancel";
		assert.deepEqual(h.modalHints(120), [full]);
		for (const width of [60, 40]) {
			const hints = h.modalHints(width);
			assert.equal(hints.join(" ").replace(/ +/g, " "), full.replace(/ +/g, " "), `${width} columns`);
			assert.ok(hints.length > 1 && hints.every((row) => visibleWidth(row) <= width - 8), `${width} columns: ${hints.join("\n")}`);
		}
	});
});

describe("long records", () => {
	const greek = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega";

	test("are truncated in their row and wrapped in the preview, up to a few rows, at a narrow width", async (t) => {
		const h = harnessWithPrompts(t, [greek]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalList(30), ["› alpha beta gamma delt…"]);
		assert.deepEqual(h.modalPreview(30), [
			"alpha beta gamma delta",
			"epsilon zeta eta theta",
			"iota kappa lambda mu",
			"nu xi omicron pi rho …",
		]);
	});

	test("show their first lines in the preview, with line breaks intact", async (t) => {
		const h = harnessWithPrompts(t, ["one\ntwo\n\nfour\nfive\nsix"]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalList(), ["› one ↵ two ↵ four ↵ five ↵ six"]);
		assert.deepEqual(h.modalPreview(), ["one", "two", "", "four …"]);
	});

	test("that fill the preview exactly show no ellipsis", async (t) => {
		const h = harnessWithPrompts(t, ["one\ntwo\nthree\nfour"]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalPreview(), ["one", "two", "three", "four"]);
	});

	test("never have a wide character split, in their row or the preview", async (t) => {
		const h = harnessWithPrompts(t, ["你好世界你好世界你好世界你好世界"]);
		await h.start();
		await pressSearchKey(h);

		const lines = h.overlayLines(21);
		assert.deepEqual(h.modalList(21), ["› 你好世界你好…"]);
		assert.deepEqual(h.modalPreview(21), ["你好世界你好", "世界你好世界", "你好世界"]);
		assert.deepEqual(
			lines.map((line) => visibleWidth(line)),
			lines.map(() => 21),
		);
	});

	test("whose lines are a thousand blank lines apart are still one whole row", async (t) => {
		const h = harnessWithPrompts(t, [`start${"\n".repeat(1000)}end`]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalList(), ["› start ↵ end"]);
		assert.deepEqual(h.modalPreview(), ["start", "", "", " …"]);
	});

	test("of many-character graphemes show in the preview all that fits, unsplit", async (t) => {
		const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"; // one grapheme: 11 UTF-16 code units, 2 columns
		const accented = "e\u0301"; // one grapheme: 2 code units, 1 column
		const h = harnessWithPrompts(t, [`${family.repeat(12)}\nsecond line`, `${accented.repeat(70)}\nsecond line`]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalPreview(30), [accented.repeat(22), accented.repeat(22), accented.repeat(22), `${accented.repeat(4)} …`]);
		h.press(Keys.up);
		assert.deepEqual(h.modalPreview(30), [family.repeat(11), family, "second line"]);
		assert.deepEqual(h.modalList(30), [`› ${family.repeat(10)}…`, `  ${accented.repeat(21)}…`]);
		const lines = h.overlayLines(30);
		assert.deepEqual(
			lines.map((line) => visibleWidth(line)),
			lines.map(() => 30),
		);
	});

	test("show in the preview the lines after whitespace wider than the preview, as they would whole", async (t) => {
		const h = harnessWithPrompts(t, [`first${" ".repeat(200)}\nsecond`, `a${" ".repeat(300)}b c`]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalPreview(40), ["a", "b c"]);
		h.press(Keys.up);
		assert.deepEqual(h.modalPreview(40), ["first", "second"]);
	});

	test("look in their row and the preview as Pi would render them whole", async (t) => {
		// The reference: the whole record collapsed into a row, or wrapped by Pi, then cut to fit.
		const wholeRow = (text: string, width: number) =>
			stripAnsi(truncateToWidth(`› ${text.replace(/\s*(?:\r\n|\r|\n)\s*/g, " ↵ ").replace(/\t/g, " ")}`, width, "…")).trimEnd();
		const wholePreview = (text: string, width: number) => {
			const rows = wrapTextWithAnsi(text.replace(/\t/g, "    "), width).map((row) => stripAnsi(row).trimEnd());
			const shown = rows.slice(0, 4);
			if (rows.length > 4) shown[3] = `${stripAnsi(truncateToWidth(shown[3] ?? "", width - 2, ""))} …`;
			while (shown.at(-1) === "") shown.pop();
			return shown;
		};
		// Records built from pieces that end rows and prefixes awkwardly: runs of whitespace, line
		// breaks of every kind, characters of many code units or two columns, and long words.
		const pieces = ["word", "lorem", " ", "  ", " ".repeat(60), "\t", "\t\t\t", "\n", "\r\n", "\r", "\n\n\n"];
		pieces.push("\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}", "é", "你好", "x".repeat(70), "y".repeat(25));
		let seed = 42;
		const random = (n: number) => {
			seed = (seed * 1103515245 + 12345) % 2 ** 31;
			return Math.floor((seed / 2 ** 31) * n);
		};
		const texts = Array.from({ length: 40 }, (_, i) =>
			[`${i} `, ...Array.from({ length: 1 + random(120) }, () => pieces[random(pieces.length)])].join(""),
		);
		const h = harnessWithPrompts(t, texts);
		await h.start();
		await pressSearchKey(h);

		for (const text of texts.toReversed()) {
			for (const width of [30, 47, 80]) {
				const where = `${width} columns: ${JSON.stringify(text)}`;
				assert.equal(h.modalList(width).find((row) => row.startsWith("›")), wholeRow(text, width - 6), where);
				assert.deepEqual(h.modalPreview(width), wholePreview(text, width - 8), where);
			}
			h.press(Keys.up);
		}
	});

	test("collapse whitespace wider than the row before a line break, as they would whole", async (t) => {
		const h = harnessWithPrompts(t, [`first${" ".repeat(200)}\nsecond`, `third${"\t".repeat(200)}\r\nfourth`]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalList(44), ["  first ↵ second", "› third ↵ fourth"]);
	});

	test("break lines at a lone carriage return too, as Pi's editor does", async (t) => {
		const h = harnessWithPrompts(t, ["first\rsecond\r\nthird"]);
		await h.start();
		await pressSearchKey(h);

		assert.deepEqual(h.modalList(), ["› first ↵ second ↵ third"]);
		assert.deepEqual(h.modalPreview(), ["first", "second", "third"]);
	});
});

describe("the preview", () => {
	test("follows the selection, with the selected record's last use", async (t) => {
		const h = useHarness(t);
		setHome(h, h.root);
		h.writeSession({
			cwd: h.cwd,
			prompts: [
				{ text: "first\nprompt", timestamp: minutesAfterT0(1) },
				{ text: "second prompt", timestamp: minutesAfterT0(62) },
			],
		});
		await h.start();
		await pressSearchKey(h);
		assert.deepEqual(h.modalPreview(), ["second prompt"]);
		assert.equal(h.modalLastUsed(), `2026-11-01 10:02 · ${join("~", "work", "project")}`);

		h.press(Keys.up);

		assert.deepEqual(h.modalPreview(), ["first", "prompt"]);
		assert.equal(h.modalLastUsed(), `2026-11-01 09:01 · ${join("~", "work", "project")}`);
	});

	test("names the last use in local time, and a directory outside home in full", async (t) => {
		const h = useHarness(t);
		h.setEnv("TZ", "Asia/Tokyo"); // UTC+9, without daylight saving time
		setHome(h, h.path("work/pro")); // merely starts with the home directory's name: not inside it
		h.writeSession({ cwd: h.cwd, prompts: [{ text: "a prompt", timestamp: minutesAfterT0(1) }] });
		await h.start();
		await pressSearchKey(h);

		assert.equal(h.modalLastUsed(200), `2026-11-01 18:01 · ${h.cwd}`);
	});

	test("names the home directory itself as ~", async (t) => {
		const h = useHarness(t);
		setHome(h, h.cwd);
		h.writeSession({ cwd: h.cwd, prompts: [{ text: "a prompt", timestamp: minutesAfterT0(1) }] });
		await h.start();
		await pressSearchKey(h);

		assert.equal(h.modalLastUsed(), "2026-11-01 09:01 · ~");
	});

	test("keeps the end of a long directory, which names the project, on a narrow terminal", async (t) => {
		const h = useHarness(t, { cwd: "code/some/deeply/nested/project" });
		setHome(h, h.root);
		h.writeSession({ cwd: h.cwd, prompts: [{ text: "a prompt", timestamp: minutesAfterT0(1) }] });
		await h.start();
		await pressSearchKey(h);

		assert.equal(h.modalLastUsed(40), `2026-11-01 09:01 · …sted${sep}project`);
	});

	test("leaves out a time or directory the session did not record", async (t) => {
		const h = useHarness(t);
		const noTime = { type: "message", id: "m1", parentId: null, timestamp: "not a time", message: { role: "user", content: "no time" } };
		h.writeSessionEntries({ cwd: h.cwd, entries: [noTime] });
		h.writeSessionEntries({ entries: [userEntry("m1", null, "no directory", minutesAfterT0(2))] });
		await h.start();
		await pressSearchKey(h);
		await pressSearchKey(h); // to global scope: a session without a directory is in no repo scope
		assert.deepEqual(h.modalList(), ["  no time", "› no directory"]);
		assert.equal(h.modalLastUsed(), "2026-11-01 09:02");

		h.press(Keys.up);

		assert.deepEqual(h.modalPreview(), ["no time"]);
		assert.equal(h.modalLastUsed(200), h.cwd);
	});

	test("is empty, and names no last use, while history loads and when it is empty", async (t) => {
		const h = useHarness(t);
		await h.start();
		h.press(Keys.ctrlR);
		await h.flush();
		assert.deepEqual(h.modalList(), ["Loading history…"]);
		assert.equal(h.overlayLines(24)[1], "│   Loading history…   │");
		assert.deepEqual([h.modalPreview(), h.modalLastUsed()], [[], undefined]);

		await h.loaded();
		assert.deepEqual(h.modalList(), ["No history yet"]);
		assert.equal(h.overlayLines(24)[1], "│   No history yet     │");
		assert.deepEqual([h.modalPreview(), h.modalLastUsed()], [[], undefined]);
	});

	test("is empty, and names no last use, when nothing matches or the search fails", needsStub, async (t) => {
		const h = useHarness(t, {
			stubMatcher: { responses: [{ query: "none", exitCode: 1 }, { query: "broken", exitCode: 2, stderr: "bad query" }] },
		});
		h.writeSession({ cwd: h.cwd, prompts: [{ text: "a prompt", timestamp: minutesAfterT0(1) }] });
		await h.start();
		h.type("none");
		h.press(Keys.ctrlR);
		await h.waitFor(() => h.modalList().join() === "No matches", "no matches");
		assert.equal(h.overlayLines(24)[1], "│   No matches         │");
		assert.deepEqual([h.modalPreview(), h.modalLastUsed()], [[], undefined]);

		h.press(Keys.clearLine);
		h.type("broken");
		await h.waitFor(() => h.modalList()[0]?.startsWith("Search failed") ?? false, "the search to fail");
		assert.deepEqual(h.overlayLines(24).slice(1, 3), [
			"│   Search failed: …   │",
			"│   Clear the query…   │",
		]);
		assert.deepEqual([h.modalPreview(), h.modalLastUsed()], [[], undefined]);
	});
});
