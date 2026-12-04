import { Resvg, initWasm } from "@resvg/resvg-wasm";
import type { Font as TakumiFont, Node as TakumiNode } from "@takumi-rs/core";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import satori from "satori";
import { log } from "./telemetry";

/** The fonts satori and Takumi need, committed with their licenses and copied into the image. */
export const OG_FONTS_DIR = "src/assets/fonts";

export class OgImageError extends Schema.TaggedError<OgImageError>()(
	"OgImageError",
	{
		message: Schema.String,
		cause: Schema.optional(Schema.Defect()),
	},
) {}

export interface OgImageOptions {
	readonly hostname: string;
	readonly title: string;
	readonly author: string | null;
	readonly published: string | null;
	readonly theme: string;
}

// Scissors icon SVG path (from scissors.svg)
const scissorsPath =
	"M526 304q0 -83 50 -139t123 -56q55 0 100.5 31.5t73 83.5t27.5 115q0 82 -49 138t-120 56q-85 0 -145 -67t-60 -162zM599 304q0 64 38.5 109.5t93.5 45.5q40 0 68 -34.5t28 -85.5q0 -63 -38.5 -109.5t-89.5 -46.5q-42 0 -71 34.5t-29 86.5zM1369 870q0 -28 -20 -48t-50 -20q-28 0 -48 19.5t-20 48.5q0 28 19.5 48.5t49.5 20.5q28 0 48.5 -20t20.5 -49zM758 666q90 0 147.5 8t93.5 28l96 -180q-72 -71 -72 -164q0 -107 -43.5 -193t-118 -136.5t-168.5 -50.5q-85 0 -151.5 40.5t-104 112.5t-37.5 167q0 98 50 182t132 135t176 51zM758 746q-117 0 -216.5 -62t-160.5 -164t-61 -222q0 -117 48 -207t132.5 -141.5t192.5 -51.5q116 0 208.5 61.5t147 165.5t54.5 233q0 42 21.5 73t72.5 73l-184 342q-43 -64 -97.5 -82t-157.5 -18zM970 779l68 -43l719 1143q43 -21 43 -65q0 -23 -10 -56.5t-31 -87.5l-334 -873l-281 -232l53 -61l296 245l340 891q21 55 32 99t11 79q0 59 -35 97t-115 63zM1842 666q95 0 176.5 -51t131.5 -135t50 -182q0 -95 -37.5 -167t-103.5 -112.5t-152 -40.5q-93 0 -168 50.5t-118.5 136.5t-43.5 193q0 93 -72 164l96 180q36 -20 93.5 -28t147.5 -8zM1842 746q-103 0 -157.5 18t-97.5 82l-184 -342q51 -42 72.5 -73t21.5 -73q0 -129 54.5 -233t147.5 -165.5t208 -61.5q109 0 193 51.5t132 141.5t48 207q0 120 -60.5 222t-160.5 164t-217 62zM1328 1257l-454 721q-80 -25 -115 -63t-35 -97q0 -35 11 -79t32 -99l304 -796l53 84l-283 742q-21 54 -31 87.5t-10 56.5q0 44 43 65l437 -697zM1264 618l139 -114l55 59l-129 106zM1485 858l77 -120l67 43l-109 169zM2074 304q0 95 -59.5 162t-145.5 67q-71 0 -120 -56t-49 -138q0 -63 27.5 -115t73.5 -83.5t100 -31.5q73 0 123 56t50 139zM2001 304q0 -52 -29 -86.5t-71 -34.5q-51 0 -89.5 46.5t-38.5 109.5q0 51 28 85.5t68 34.5q55 0 93.5 -45.5t38.5 -109.5z";

const colors = {
	light: {
		bg: "#fffcf0",
		text: "#100f0f",
		textMuted: "#6f6e69",
		textFaint: "#b7b5ac",
	},
	dark: {
		bg: "#100f0f",
		text: "#cecdc3",
		textMuted: "#878580",
		textFaint: "#575653",
	},
};

function truncateText(text: string, maxLength: number): string {
	if (text.length <= maxLength) return text;
	const truncated = text.substring(0, maxLength);
	const lastSpace = truncated.lastIndexOf(" ");
	return `${truncated.substring(0, lastSpace > 0 ? lastSpace : maxLength)}...`;
}

// Satori's element types are too complex to spell out here.
type SatoriElement = any;

export function createOgElement(
	hostname: string,
	title: string,
	author: string | null,
	published: string | null,
	c: (typeof colors)["light"],
): SatoriElement {
	return {
		type: "div",
		props: {
			style: {
				height: "100%",
				width: "100%",
				display: "flex",
				flexDirection: "column",
				justifyContent: "space-between",
				backgroundColor: c.bg,
				padding: "60px",
			},
			children: [
				{
					type: "div",
					props: {
						style: { display: "flex", alignItems: "center" },
						children: {
							type: "span",
							props: {
								style: {
									fontSize: "24px",
									color: c.textMuted,
									fontFamily: "Inter",
								},
								children: hostname,
							},
						},
					},
				},
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							flexDirection: "column",
							gap: "20px",
							flex: 1,
							justifyContent: "center",
						},
						children: [
							{
								type: "div",
								props: {
									style: {
										fontSize: "56px",
										fontFamily: "Source Serif",
										fontWeight: 600,
										color: c.text,
										lineHeight: 1.2,
										maxWidth: "1000px",
									},
									children: title,
								},
							},
							...(author || published
								? [
										{
											type: "div",
											props: {
												style: {
													fontSize: "28px",
													color: c.textMuted,
													fontFamily: "Inter",
												},
												children: [
													author ? `by ${author}` : "",
													author && published ? " · " : "",
													published || "",
												].join(""),
											},
										},
									]
								: []),
						],
					},
				},
				{
					type: "div",
					props: {
						style: {
							display: "flex",
							justifyContent: "flex-end",
							alignItems: "center",
							gap: "8px",
						},
						children: [
							{
								type: "svg",
								props: {
									width: "20",
									height: "16",
									viewBox: "-10 0 2610 2048",
									children: {
										type: "path",
										props: {
											fill: c.textFaint,
											d: scissorsPath,
										},
									},
								},
							},
							{
								type: "span",
								props: {
									style: {
										fontSize: "20px",
										color: c.textFaint,
										fontFamily: "Inter",
									},
									children: "Yazzy",
								},
							},
						],
					},
				},
			],
		},
	};
}

const encoder = new TextEncoder();

function svgToTakumiImage(node: SatoriElement): TakumiNode {
	const { width, height, viewBox, children } = node.props;
	const paths = Array.isArray(children) ? children : [children];
	const markup = paths
		.map(
			(path: SatoriElement) =>
				`<path fill="${path.props.fill}" d="${path.props.d}"/>`,
		)
		.join("");
	return {
		type: "image",
		src: encoder.encode(
			`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">${markup}</svg>`,
		),
		style: { width: Number(width), height: Number(height) },
	};
}

/** The same element tree satori gets, in Takumi's node shape. */
export function createTakumiElement(element: SatoriElement): TakumiNode {
	if (typeof element === "string") return { type: "text", text: element };
	if (element.type === "svg") return svgToTakumiImage(element);

	const children: TakumiNode[] = (
		Array.isArray(element.props.children)
			? element.props.children
			: [element.props.children]
	).map(createTakumiElement);

	if (children.length === 1 && children[0]?.type === "text") {
		return {
			...children[0],
			style: { ...children[0].style, ...element.props.style },
		};
	}
	return {
		type: "container",
		style: element.props.style,
		children,
	};
}

/** satori wants an ArrayBuffer; Effect's FileSystem gives a Uint8Array view. */
function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	return data.buffer.slice(
		data.byteOffset,
		data.byteOffset + data.byteLength,
	) as ArrayBuffer;
}

const loadFonts = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const read = (file: string) =>
		fs.readFile(path.join(OG_FONTS_DIR, file)).pipe(
			Effect.mapError(
				(cause) =>
					new OgImageError({
						message: `Could not read the bundled font ${file}`,
						cause,
					}),
			),
		);
	const [inter, sourceSerif] = yield* Effect.all([
		read("inter-latin-400-normal.ttf"),
		read("noto-serif-latin-600-normal.ttf"),
	]);
	return {
		inter: toArrayBuffer(inter),
		sourceSerif: toArrayBuffer(sourceSerif),
	};
});

const optionsFor = (options: OgImageOptions) => ({
	c: options.theme === "dark" ? colors.dark : colors.light,
	title: truncateText(options.title || "Untitled", 100),
});

// initWasm may run only once per process, and tests build the layer repeatedly.
let resvgReady: Promise<void> | undefined;

const loadResvg = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const wasmPath = yield* path
		.fromFileUrl(
			new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")),
		)
		.pipe(
			Effect.mapError(
				(cause) =>
					new OgImageError({
						message: "Could not locate the resvg wasm",
						cause,
					}),
			),
		);
	const wasm = yield* fs.readFile(wasmPath).pipe(
		Effect.mapError(
			(cause) =>
				new OgImageError({
					message: `Could not read the resvg wasm at ${wasmPath}`,
					cause,
				}),
		),
	);
	yield* Effect.tryPromise({
		try: () => (resvgReady ??= initWasm(wasm)),
		catch: (cause) =>
			new OgImageError({
				message: "Could not initialise the resvg wasm",
				cause,
			}),
	});
});

/** Turns satori's SVG into a 1200 px wide PNG. */
export class SvgRasterizer extends Context.Service<
	SvgRasterizer,
	{
		readonly toPng: (
			svg: string,
			background: string,
		) => Uint8Array<ArrayBuffer>;
	}
>()("yazzy/SvgRasterizer") {
	/** resvg compiled to wasm: runs on any runtime, without a platform binary. */
	static readonly wasm = Layer.effect(
		SvgRasterizer,
		Effect.as(
			loadResvg,
			SvgRasterizer.of({
				toPng: (svg, background) =>
					new Uint8Array(
						new Resvg(svg, {
							background,
							fitTo: { mode: "width", value: 1200 },
						})
							.render()
							.asPng(),
					),
			}),
		),
	);

	/**
	 * resvg's native binding. On a shared Fly CPU wasm made OG images 20-30%
	 * slower. Imported on demand, so a platform without the binary can fall
	 * back to wasm.
	 */
	static readonly native = Layer.effect(
		SvgRasterizer,
		Effect.tryPromise({
			try: async () => {
				const { Resvg: NativeResvg } = await import("@resvg/resvg-js");
				// Satori already turns text into paths. Scanning system fonts
				// would cost seconds per image and change nothing.
				const font = { loadSystemFonts: false };
				new NativeResvg("<svg xmlns='http://www.w3.org/2000/svg'/>", { font });
				return SvgRasterizer.of({
					toPng: (svg, background) =>
						new Uint8Array(
							new NativeResvg(svg, {
								background,
								font,
								fitTo: { mode: "width", value: 1200 },
							})
								.render()
								.asPng(),
						),
				});
			},
			catch: (cause) =>
				new OgImageError({
					message: "Could not load resvg's native binding",
					cause,
				}),
		}),
	);

	/** Native where its binary loads, wasm otherwise. */
	static readonly nativeOrWasm = SvgRasterizer.native.pipe(
		Layer.catchTag("OgImageError", (error) => {
			log.warn("Rendering OG images with wasm resvg", {
				"error.message": error.message,
			});
			return SvgRasterizer.wasm;
		}),
	);
}

/** The slice of Takumi's Renderer the OgImage layers use. */
interface TakumiRenderer {
	readonly registerFont: (font: TakumiFont) => Promise<unknown>;
	readonly render: (
		source: TakumiNode,
		options: {
			readonly width: number;
			readonly height: number;
			readonly format: "png";
		},
	) => Promise<Uint8Array>;
}

const loadNativeTakumi = Effect.tryPromise({
	try: async () => {
		const { Renderer } = await import("@takumi-rs/core");
		return new Renderer() as unknown as TakumiRenderer;
	},
	catch: (cause) =>
		new OgImageError({
			message: "Could not load Takumi's native binding",
			cause,
		}),
});

let takumiWasmReady: Promise<unknown> | undefined;

const loadWasmTakumi = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const wasmPath = yield* path
		.fromFileUrl(
			new URL(import.meta.resolve("@takumi-rs/wasm/takumi_wasm_bg.wasm")),
		)
		.pipe(
			Effect.mapError(
				(cause) =>
					new OgImageError({
						message: "Could not locate the Takumi wasm",
						cause,
					}),
			),
		);
	const wasm = yield* fs.readFile(wasmPath).pipe(
		Effect.mapError(
			(cause) =>
				new OgImageError({
					message: `Could not read the Takumi wasm at ${wasmPath}`,
					cause,
				}),
		),
	);
	return yield* Effect.tryPromise({
		try: async () => {
			const { default: init, Renderer } = await import("@takumi-rs/wasm");
			await (takumiWasmReady ??= init({ module_or_path: wasm }));
			return new Renderer() as unknown as TakumiRenderer;
		},
		catch: (cause) =>
			new OgImageError({
				message: "Could not initialise the Takumi wasm",
				cause,
			}),
	});
});

type OgImageService = {
	readonly render: (
		options: OgImageOptions,
	) => Effect.Effect<Uint8Array<ArrayBuffer>, OgImageError>;
};

const takumiLayer = <R>(
	service: Context.Key<OgImage, OgImageService>,
	loadRenderer: Effect.Effect<TakumiRenderer, OgImageError, R>,
) =>
	Layer.effect(
		service,
		Effect.gen(function* () {
			const fonts = yield* loadFonts;
			const renderer = yield* loadRenderer;
			yield* Effect.tryPromise({
				try: () =>
					Promise.all([
						renderer.registerFont({
							name: "Inter",
							data: fonts.inter,
							weight: 400,
							style: "normal",
						}),
						renderer.registerFont({
							name: "Source Serif",
							data: fonts.sourceSerif,
							weight: 600,
							style: "normal",
						}),
					]),
				catch: (cause) =>
					new OgImageError({
						message: "Could not register the bundled fonts with Takumi",
						cause,
					}),
			});

			const render = Effect.fn("OgImage.render")(function* (
				options: OgImageOptions,
			) {
				const { c, title } = optionsFor(options);
				const node = createTakumiElement(
					createOgElement(
						options.hostname,
						title,
						options.author,
						options.published,
						c,
					),
				);
				const png = yield* Effect.tryPromise({
					try: () =>
						renderer.render(node, { width: 1200, height: 630, format: "png" }),
					catch: (cause) =>
						new OgImageError({
							message: "Could not render the OG image with Takumi",
							cause,
						}),
				});
				return new Uint8Array(png);
			});

			return OgImage.of({ render });
		}),
	);

const satoriResvgLayer = (service: Context.Key<OgImage, OgImageService>) =>
	Layer.effect(
		service,
		Effect.gen(function* () {
			const fonts = yield* loadFonts;
			const rasterizer = yield* SvgRasterizer;

			const render = Effect.fn("OgImage.render")(function* (
				options: OgImageOptions,
			) {
				const { c, title } = optionsFor(options);
				const element = createOgElement(
					options.hostname,
					title,
					options.author,
					options.published,
					c,
				);

				const svg = yield* Effect.tryPromise({
					try: () =>
						satori(element, {
							width: 1200,
							height: 630,
							fonts: [
								{
									name: "Inter",
									data: fonts.inter,
									weight: 400,
									style: "normal",
								},
								{
									name: "Source Serif",
									data: fonts.sourceSerif,
									weight: 600,
									style: "normal",
								},
							],
						}),
					catch: (cause) =>
						new OgImageError({
							message: "Could not render the OG image to SVG",
							cause,
						}),
				});

				return yield* Effect.try({
					try: () => rasterizer.toPng(svg, c.bg),
					catch: (cause) =>
						new OgImageError({
							message: "Could not render the OG image to PNG",
							cause,
						}),
				});
			});

			return OgImage.of({ render });
		}),
	);

/** Renders the Open Graph image without touching the network. */
export class OgImage extends Context.Service<OgImage, OgImageService>()(
	"yazzy/OgImage",
) {
	/** Satori for layout, resvg for pixels: the renderer the app uses by default. */
	static readonly satoriResvg = satoriResvgLayer(this);
	static readonly takumi = takumiLayer(this, loadNativeTakumi);
	static readonly takumiWasm = takumiLayer(this, loadWasmTakumi);
	static readonly layer = this.satoriResvg;
}
