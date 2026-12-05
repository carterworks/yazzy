import { describe, expect, test } from "bun:test";
import { PNG } from "pngjs";
import { articleHtml, html } from "./fixtures";
import { contractApp } from "./harness";

const app = await contractApp();

const RTL_TITLE = "كتاب جميل";
// Same length, same single space: with no font covering either title, both
// render as the same notdef boxes, so only real glyphs make the images differ.
const TOFU_TITLE = Array.from(RTL_TITLE, (character, index) =>
	character === " " ? " " : String.fromCodePoint(0xe000 + index),
).join("");

const clip = async (pathname: string, title: string, lang: string) => {
	app.fixtures.route(pathname, () =>
		html(articleHtml(pathname, { title, lang })),
	);
	const { response } = await app.request(app.fixtures.clipPath(pathname));
	expect(response.status).toBe(200);
	return app.fixtures.url(pathname);
};

const ogImage = async (articleUrl: string) => {
	const { response, body } = await app.request(
		`/api/og?url=${encodeURIComponent(articleUrl)}`,
	);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("image/png");
	return PNG.sync.read(Buffer.from(body));
};

// The title sits alone in the middle band: above the byline, below the
// hostname. Comparing that band ignores the identical header and footer.
const TITLE_BAND = { left: 60, top: 150, right: 1140, bottom: 460 };

function bandDifference(a: PNG, b: PNG) {
	let different = 0;
	let pixels = 0;
	for (let y = TITLE_BAND.top; y < TITLE_BAND.bottom; y += 1) {
		for (let x = TITLE_BAND.left; x < TITLE_BAND.right; x += 1) {
			const offset = (y * a.width + x) * 4;
			const distance = Math.max(
				Math.abs(a.data[offset]! - b.data[offset]!),
				Math.abs(a.data[offset + 1]! - b.data[offset + 1]!),
				Math.abs(a.data[offset + 2]! - b.data[offset + 2]!),
			);
			if (distance > 24) different += 1;
			pixels += 1;
		}
	}
	return { different, pixels, fraction: different / pixels };
}

describe("GET /api/og with right-to-left titles", () => {
	test("draws Arabic glyphs instead of tofu boxes", async () => {
		const rtlUrl = await clip("/og-rtl/rtl", RTL_TITLE, "ar");
		const tofuUrl = await clip("/og-rtl/tofu", TOFU_TITLE, "ar");

		const [rtl, tofu] = await Promise.all([ogImage(rtlUrl), ogImage(tofuUrl)]);
		expect(rtl.width).toBe(1200);
		expect(rtl.height).toBe(630);

		const difference = bandDifference(rtl, tofu);
		expect(difference.fraction).toBeGreaterThan(0.005);
	}, 30_000);
});
