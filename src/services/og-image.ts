import type { Font as TakumiFont, Node as TakumiNode } from "@takumi-rs/core";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { hasText } from "../utils";
import { log } from "./telemetry";

/** The fonts Takumi needs, committed with their licenses and copied into the image. */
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
	readonly direction?: "ltr" | "rtl" | null;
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

type Style = NonNullable<TakumiNode["style"]>;

const container = (style: Style, children: TakumiNode[]): TakumiNode => ({
	type: "container",
	style,
	children,
});

const text = (
	content: string,
	style: Style,
	dir?: "ltr" | "rtl",
): TakumiNode => ({
	type: "text",
	text: content,
	style,
	...(dir === undefined ? {} : { dir }),
});

const encoder = new TextEncoder();

const scissors = (fill: string): TakumiNode => ({
	type: "image",
	src: encoder.encode(
		`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="16" viewBox="-10 0 2610 2048"><path fill="${fill}" d="${scissorsPath}"/></svg>`,
	),
	style: { width: 20, height: 16 },
});

export function createOgElement(
	hostname: string,
	title: string,
	author: string | null,
	published: string | null,
	c: (typeof colors)["light"],
	direction?: "ltr" | "rtl" | null,
): TakumiNode {
	const byline = [hasText(author) ? `by ${author}` : "", published ?? ""]
		.filter((part) => part !== "")
		.join(" · ");

	return container(
		{
			height: "100%",
			width: "100%",
			display: "flex",
			flexDirection: "column",
			justifyContent: "space-between",
			backgroundColor: c.bg,
			padding: "60px",
		},
		[
			container({ display: "flex", alignItems: "center" }, [
				text(hostname, {
					fontSize: "24px",
					color: c.textMuted,
					fontFamily: "Inter",
				}),
			]),
			container(
				{
					display: "flex",
					flexDirection: "column",
					gap: "20px",
					flex: 1,
					justifyContent: "center",
				},
				[
					text(
						title,
						{
							fontSize: "56px",
							fontFamily: "Source Serif",
							fontWeight: 600,
							color: c.text,
							lineHeight: 1.2,
							maxWidth: direction === "rtl" ? "100%" : "1000px",
						},
						direction ?? undefined,
					),
					...(byline === ""
						? []
						: [
								text(byline, {
									fontSize: "28px",
									color: c.textMuted,
									fontFamily: "Inter",
								}),
							]),
				],
			),
			container(
				{
					display: "flex",
					justifyContent: "flex-end",
					alignItems: "center",
					gap: "8px",
				},
				[
					scissors(c.textFaint),
					text("Yazzy", {
						fontSize: "20px",
						color: c.textFaint,
						fontFamily: "Inter",
					}),
				],
			),
		],
	);
}

// Takumi picks a face per codepoint from a family's unicode ranges, so each
// script's font joins the Latin family without taking any Latin glyph.
const ARABIC_RANGES: [number, number][] = [
	[0x0020, 0x0020],
	[0x0600, 0x06ff],
	[0x0750, 0x077f],
	[0x08a0, 0x08ff],
	[0xfb50, 0xfdff],
	[0xfe70, 0xfeff],
	[0x200c, 0x200f],
];

const HEBREW_RANGES: [number, number][] = [
	[0x0020, 0x0020],
	[0x0590, 0x05ff],
	[0xfb1d, 0xfb4f],
	[0x200c, 0x200f],
];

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
	const [inter, sourceSerif, naskhArabic, sansArabic, serifHebrew, sansHebrew] =
		yield* Effect.all([
			read("inter-latin-400-normal.ttf"),
			read("noto-serif-latin-600-normal.ttf"),
			read("noto-naskh-arabic-600-normal.ttf"),
			read("noto-sans-arabic-400-normal.ttf"),
			read("noto-serif-hebrew-600-normal.ttf"),
			read("noto-sans-hebrew-400-normal.ttf"),
		]);
	return {
		inter,
		sourceSerif,
		naskhArabic,
		sansArabic,
		serifHebrew,
		sansHebrew,
	};
});

const optionsFor = (options: OgImageOptions) => ({
	c: options.theme === "dark" ? colors.dark : colors.light,
	title: truncateText(options.title || "Untitled", 100),
});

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

const nativeLoadError = (cause: unknown) =>
	new OgImageError({
		message: "Could not load Takumi's native binding",
		cause,
	});

const loadNativeTakumi = Effect.gen(function* () {
	const { Renderer } = yield* Effect.tryPromise({
		try: () => import("@takumi-rs/core"),
		catch: nativeLoadError,
	});
	return yield* Effect.try({
		try: () => new Renderer() as unknown as TakumiRenderer,
		catch: nativeLoadError,
	});
});

const wasmInitError = (cause: unknown) =>
	new OgImageError({
		message: "Could not initialise the Takumi wasm",
		cause,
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
	const { default: init, Renderer } = yield* Effect.tryPromise({
		try: () => import("@takumi-rs/wasm"),
		catch: wasmInitError,
	});
	yield* Effect.tryPromise({
		try: () => (takumiWasmReady ??= init({ module_or_path: wasm })),
		catch: wasmInitError,
	});
	return yield* Effect.try({
		try: () => new Renderer() as unknown as TakumiRenderer,
		catch: wasmInitError,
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
						renderer.registerFont({
							name: "Source Serif",
							data: fonts.naskhArabic,
							weight: 600,
							style: "normal",
							unicodeRange: ARABIC_RANGES,
						}),
						renderer.registerFont({
							name: "Source Serif",
							data: fonts.serifHebrew,
							weight: 600,
							style: "normal",
							unicodeRange: HEBREW_RANGES,
						}),
						renderer.registerFont({
							name: "Inter",
							data: fonts.sansArabic,
							weight: 400,
							style: "normal",
							unicodeRange: ARABIC_RANGES,
						}),
						renderer.registerFont({
							name: "Inter",
							data: fonts.sansHebrew,
							weight: 400,
							style: "normal",
							unicodeRange: HEBREW_RANGES,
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
				const node = createOgElement(
					options.hostname,
					title,
					options.author,
					options.published,
					c,
					options.direction,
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

/** Renders the Open Graph image without touching the network. */
export class OgImage extends Context.Service<OgImage, OgImageService>()(
	"yazzy/services/og-image/OgImage",
) {
	/** Takumi's native binding. */
	static readonly takumi = takumiLayer(this, loadNativeTakumi);

	/** Takumi compiled to wasm: runs on any runtime, without a platform binary. */
	static readonly takumiWasm = takumiLayer(this, loadWasmTakumi);

	/**
	 * Native where its binary loads, wasm otherwise. The native loader is a
	 * parameter so a test can make it fail without hiding a real binary.
	 */
	static readonly takumiNativeOrWasm = (
		native: Effect.Effect<
			TakumiRenderer,
			OgImageError,
			FileSystem.FileSystem | Path.Path
		>,
	) =>
		takumiLayer(this, native).pipe(
			Layer.catchTag("OgImageError", (error) =>
				log
					.warn("Rendering OG images with wasm Takumi", {
						"error.message": error.message,
					})
					.pipe(Effect.as(takumiLayer(this, loadWasmTakumi)), Layer.unwrap),
			),
		);

	/** The renderer the app uses: native Takumi, falling back to wasm. */
	static readonly layer = this.takumiNativeOrWasm(loadNativeTakumi);
}
