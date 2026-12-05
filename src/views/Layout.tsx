import type { Child, PropsWithChildren } from "hono/jsx";
import { version } from "../../package.json" with { type: "json" };
import { Moon } from "./icons/Moon";
import { Sun } from "./icons/Sun";
import { SunFog } from "./icons/SunFog";

export type Theme = "light" | "dark" | "system";

/** The theme the visitor last picked, from the cookie the toggle sets. */
export function themeFromCookie(value: string | undefined): Theme {
	return value === "light" || value === "dark" ? value : "system";
}

const LINK =
	"underline transition-colors duration-200 ease rounded hover:bg-base-100 dark:hover:bg-base-800";

const ThemeToggle = ({ theme }: { theme: Theme }) => (
	<button
		type="button"
		id="theme-toggle"
		class="px-2 py-1 rounded transition-colors duration-200 ease text-center border cursor-pointer bg-paper hover:bg-base-150 active:bg-base-100 border-base-100 dark:bg-base-900 dark:hover:bg-base-800 dark:active:bg-base-850 dark:border-base-900"
		aria-label="Toggle theme"
		title="Toggle theme"
		data-theme={theme}
	>
		<span class="icon-container">
			<Sun class="h-4 theme-icon theme-icon-light" />
			<Moon class="h-4 theme-icon theme-icon-dark" />
			<SunFog class="h-4 theme-icon theme-icon-system" />
		</span>
	</button>
);

type LayoutProps = PropsWithChildren<{
	title: string;
	theme: Theme;
	/** Extra elements for <head>. */
	head?: Child;
	/** Controls shown beside the site name. */
	header?: Child;
	class?: string;
}>;

export const Layout = ({
	title,
	theme,
	head,
	header,
	class: className = "",
	children,
}: LayoutProps) => (
	<html
		lang="en"
		class={["md:text-lg", theme === "system" ? "" : theme]
			.filter(Boolean)
			.join(" ")}
	>
		<head>
			<meta charset="UTF-8" />
			<meta name="viewport" content="width=device-width, initial-scale=1.0" />
			<meta name="color-scheme" content="light dark" />
			<title>{title}</title>
			<link rel="manifest" href="/manifest.webmanifest" />
			<link rel="icon" href="/scissors.svg" type="image/svg+xml" />
			<link rel="stylesheet" href="/styles.min.css" />
			<script src="/scripts.mjs" type="module" defer async></script>
			<script src="/theme-toggle.mjs" type="module"></script>
			<script src="/article-count.mjs" type="module"></script>
			{head}
		</head>
		<body class="text-base bg-paper font-geometric-humanist dark:bg-black text-black dark:text-base-200 px-4 py-2 space-y-8 max-w-prose mx-auto">
			<header
				class="flex items-center gap-2 print:hidden"
				style={{ viewTransitionName: "header" }}
			>
				<div class="me-auto">
					<h1 class="text-2xl font-didone">
						<a
							href="/"
							class="transition-colors duration-200 ease rounded hover:bg-base-100 dark:hover:bg-base-800"
						>
							yazzy
						</a>
					</h1>
					<p class="text-xs">Plain ol' reading</p>
				</div>
				{header}
				<ThemeToggle theme={theme} />
			</header>
			<div class={className}>{children}</div>
			<footer
				class="flex justify-between items-end print:hidden"
				style={{ viewTransitionName: "footer" }}
			>
				<ul>
					<li>
						<a
							href="https://github.com/carterworks/yazzy"
							target="_blank"
							rel="noreferrer"
							class={LINK}
						>
							Github
						</a>
					</li>
					<li>
						<a href="/api/db-dump" rel="nofollow" class={LINK}>
							Download db dump
						</a>
					</li>
					<li>
						<a href="/ui" class={LINK}>
							UI Components
						</a>
					</li>
				</ul>
				<div class="text-end">
					<div>v{version}</div>
					<div>
						Article count: <span id="article-count">0</span>
					</div>
				</div>
			</footer>
		</body>
	</html>
);
