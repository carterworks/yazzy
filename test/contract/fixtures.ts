import type { Server } from "bun";

type Handler = (request: Request) => Response | Promise<Response>;

interface Route {
	matches: (pathname: string) => boolean;
	handle: Handler;
}

export const prose =
	"This paragraph is long enough for the extractor to treat it as the article. ".repeat(
		30,
	);

export interface ArticleOptions {
	title?: string;
	author?: string;
	published?: string;
	lang?: string;
	body?: string;
}

export function articleHtml(pathname: string, options: ArticleOptions = {}) {
	const title = options.title ?? `Fixture ${pathname}`;
	const meta = [
		options.author && `<meta name="author" content="${options.author}">`,
		options.published &&
			`<meta property="article:published_time" content="${options.published}">`,
	]
		.filter(Boolean)
		.join("\n");
	return `<!doctype html><html lang="${options.lang ?? "en"}"><head><title>${title}</title>${meta}</head>
		<body><article><h1>${title}</h1>${options.body ?? `<p>${prose}</p>`}
		<img src="/a.png" srcset="http://[bad, /b.png 2x"></article></body></html>`;
}

export const html = (body: string, init: ResponseInit = {}) =>
	new Response(body, {
		...init,
		headers: { "content-type": "text/html; charset=utf-8", ...init.headers },
	});

/**
 * A local stand-in for the sites yazzy clips and the AI endpoint it calls.
 * Unregistered paths serve a plain article titled "Fixture <path>"; register
 * routes with unique path prefixes so test files don't collide.
 */
export class FixtureServer {
	readonly #routes: Route[] = [];
	readonly #server: Server<undefined>;
	readonly requests: Request[] = [];
	readonly #publicOrigin: string | undefined;

	/**
	 * `publicOrigin` is where an app that can't reach this machine's loopback,
	 * such as one deployed to Fly, finds the server through a tunnel.
	 */
	constructor(port = 0, publicOrigin?: string) {
		this.#publicOrigin = publicOrigin?.replace(/\/$/, "");
		this.#server = Bun.serve({
			port,
			hostname: "127.0.0.1",
			// Some fixtures never respond or never finish their body on purpose,
			// so the server must outlast the app's clip timeout. Bun's default is
			// 10 s, which would close the connection at the same instant a 10 s
			// CLIP_TIMEOUT_MS fires; 0 disables the timeout.
			idleTimeout: 0,
			fetch: (request) => {
				this.requests.push(request.clone());
				const { pathname } = new URL(request.url);
				const route = this.#routes.findLast((r) => r.matches(pathname));
				return route ? route.handle(request) : html(articleHtml(pathname));
			},
		});
	}

	get origin(): string {
		return this.#publicOrigin ?? `http://127.0.0.1:${this.#server.port}`;
	}

	/** Whether the app reaches these fixtures on loopback rather than through a tunnel. */
	get onLoopback(): boolean {
		return this.#publicOrigin === undefined;
	}

	route(pathname: string, handle: Handler): void {
		this.#routes.push({ matches: (p) => p === pathname, handle });
	}

	routePrefix(prefix: string, handle: Handler): void {
		this.#routes.push({ matches: (p) => p.startsWith(prefix), handle });
	}

	/** The URL of a fixture page, as yazzy is asked to clip it. */
	url(pathname: string, query = ""): string {
		return `${this.origin}${pathname}${query}`;
	}

	/** The yazzy path that clips a fixture page, such as `/http://127.0.0.1:<port>/<name>`. */
	clipPath(pathname: string, query = ""): string {
		return `/${this.url(pathname, query)}`;
	}

	stop(): void {
		this.#server.stop(true);
	}
}
