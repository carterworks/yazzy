import { describe, expect, test } from "bun:test";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { OgImage, SvgRasterizer } from "./og-image";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

const layers = {
	wasm: OgImage.satoriResvg.pipe(
		Layer.provide(SvgRasterizer.wasm),
		Layer.provideMerge(platform),
	),
	native: OgImage.satoriResvg.pipe(
		Layer.provide(SvgRasterizer.native),
		Layer.provideMerge(platform),
	),
	takumi: OgImage.takumi.pipe(Layer.provideMerge(platform)),
	"takumi-wasm": OgImage.takumiWasm.pipe(Layer.provideMerge(platform)),
};

const renderWith = (
	layer: (typeof layers)[keyof typeof layers],
	theme: string,
	options: { author?: string | null; published?: string | null } = {},
) =>
	Effect.runPromise(
		Effect.provide(
			OgImage.use((ogImage) =>
				ogImage.render({
					hostname: "example.test",
					title: "A bundled font OG image",
					author: options.author ?? "Ada Lovelace",
					published: options.published ?? "2024-01-02",
					theme,
				}),
			),
			layer,
		),
	);

function pngSize(png: Uint8Array): { width: number; height: number } {
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe.each(["wasm", "native", "takumi", "takumi-wasm"] as const)(
	"OgImage with %s",
	(kind) => {
		const render = (
			theme: string,
			options: { author?: string | null; published?: string | null } = {},
		) => renderWith(layers[kind], theme, options);

		test("renders a light 1200x630 PNG", async () => {
			const png = await render("light");
			expect(Array.from(png.slice(0, 8))).toEqual(signature);
			expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
		});

		test("renders a dark PNG that differs from the light one", async () => {
			const [light, dark] = await Promise.all([
				render("light"),
				render("dark"),
			]);
			expect(Array.from(dark.slice(0, 8))).toEqual(signature);
			expect(pngSize(dark)).toEqual({ width: 1200, height: 630 });
			expect(Buffer.compare(light, dark)).not.toBe(0);
		});

		test("renders when the author and published date are missing", async () => {
			const png = await render("light", { author: null, published: null });
			expect(Array.from(png.slice(0, 8))).toEqual(signature);
			expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
		});

		test("never fetches over the network", async () => {
			const originalFetch = globalThis.fetch;
			globalThis.fetch = (() => {
				throw new Error("OgImage must not use the network");
			}) as unknown as typeof fetch;
			try {
				const png = await render("light");
				expect(Array.from(png.slice(0, 8))).toEqual(signature);
			} finally {
				globalThis.fetch = originalFetch;
			}
		});
	},
);
