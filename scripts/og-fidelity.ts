/**
 * Renders the same cards through both Takumi backends, for comparing what
 * native and wasm do with fonts, wrapping, truncation and themes.
 *
 *   bun scripts/og-fidelity.ts /tmp/og-fidelity
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { OgImage } from "../src/services/og-image";

const outDir = resolve(process.argv[2] ?? "/tmp/og-fidelity");
await mkdir(outDir, { recursive: true });

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const layers = {
	"takumi-native": OgImage.takumi.pipe(Layer.provideMerge(platform)),
	"takumi-wasm": OgImage.takumiWasm.pipe(Layer.provideMerge(platform)),
};

const normal = {
	hostname: "example.test",
	title: "A bundled font OG image",
	author: "Ada Lovelace",
	published: "2024-01-02",
	theme: "light",
	direction: "ltr",
} as const;
const longTitle =
	"A very long title that keeps going well past the point where the card has room for it, so the renderer has to decide exactly where to put the ellipsis and how the final line should wrap";
const rtlTitle = "كيف تعرف أن كل شيء يعمل كما ينبغي";
const persianTitle = "چرا پژوهشگران ۱۲۳۴ ژرفای زندگی را میسنجند؟";
const hebrewTitle = "איך כותבים כותרת בעברית לכרטיס השיתוף?";
const mixedTitle = "מדריך ל-Open Graph בעברית";

const cases = [
	{ name: "light", options: { ...normal, theme: "light" } },
	{ name: "dark", options: { ...normal, theme: "dark" } },
	{
		name: "long-light",
		options: { ...normal, title: longTitle, theme: "light" },
	},
	{
		name: "long-dark",
		options: { ...normal, title: longTitle, theme: "dark" },
	},
	{
		name: "missing-author-light",
		options: { ...normal, author: null, published: null, theme: "light" },
	},
	{
		name: "missing-author-dark",
		options: { ...normal, author: null, published: null, theme: "dark" },
	},
	{
		name: "rtl-light",
		options: {
			...normal,
			title: rtlTitle,
			theme: "light",
			direction: "rtl",
		},
	},
	{
		name: "rtl-dark",
		options: { ...normal, title: rtlTitle, theme: "dark", direction: "rtl" },
	},
	{
		name: "persian-light",
		options: {
			...normal,
			title: persianTitle,
			theme: "light",
			direction: "rtl",
		},
	},
	{
		name: "persian-dark",
		options: {
			...normal,
			title: persianTitle,
			theme: "dark",
			direction: "rtl",
		},
	},
	{
		name: "hebrew-light",
		options: {
			...normal,
			title: hebrewTitle,
			theme: "light",
			direction: "rtl",
		},
	},
	{
		name: "hebrew-dark",
		options: {
			...normal,
			title: hebrewTitle,
			theme: "dark",
			direction: "rtl",
		},
	},
	{
		name: "mixed-light",
		options: {
			...normal,
			title: mixedTitle,
			theme: "light",
			direction: "rtl",
		},
	},
	{
		name: "mixed-dark",
		options: {
			...normal,
			title: mixedTitle,
			theme: "dark",
			direction: "rtl",
		},
	},
] as const;

const program = Effect.forEach(
	cases,
	({ name, options }) =>
		OgImage.use((ogImage) => ogImage.render(options)).pipe(
			Effect.map((png) => ({ name, png })),
		),
	{ concurrency: 1 },
);

for (const [renderer, layer] of Object.entries(layers)) {
	const rendered = await Effect.runPromise(Effect.provide(program, layer));
	for (const { name, png } of rendered) {
		const file = join(outDir, `${renderer}-${name}.png`);
		await writeFile(file, png);
		console.log(`${file} ${png.byteLength} bytes`);
	}
}
