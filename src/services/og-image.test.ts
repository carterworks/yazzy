import { describe, expect, spyOn, test } from "bun:test";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { OgImage, OgImageError } from "./og-image";
import { Telemetry } from "./telemetry";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);

const layers = {
	native: OgImage.takumi.pipe(Layer.provideMerge(platform)),
	wasm: OgImage.takumiWasm.pipe(Layer.provideMerge(platform)),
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

describe.each(["native", "wasm"] as const)("OgImage with Takumi %s", (kind) => {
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
		const [light, dark] = await Promise.all([render("light"), render("dark")]);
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
});

describe("OgImage native-or-wasm layer", () => {
	test("falls back to wasm and warns once when the native binding fails", async () => {
		const lines: Record<string, unknown>[] = [];
		const consoleLog = spyOn(console, "log").mockImplementation(
			(value: unknown) => {
				try {
					if (typeof value === "string") lines.push(JSON.parse(value));
				} catch {
					// A non-JSON line is not a log record.
				}
			},
		);
		try {
			const failing = Effect.fail(
				new OgImageError({ message: "native Takumi unavailable" }),
			);
			const layer = OgImage.takumiNativeOrWasm(failing).pipe(
				Layer.provide(Layer.orDie(Telemetry.layer)),
				Layer.provideMerge(platform),
			);

			const png = await renderWith(layer, "light");
			expect(Array.from(png.slice(0, 8))).toEqual(signature);
			expect(pngSize(png)).toEqual({ width: 1200, height: 630 });

			const warnings = lines.filter(
				(line) => line["level"] === "warn" && line["event"] === "log",
			);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]?.["msg"]).toBe("Rendering OG images with wasm Takumi");
			expect(warnings[0]?.["error.message"]).toBe("native Takumi unavailable");
		} finally {
			consoleLog.mockRestore();
		}
	});
});
