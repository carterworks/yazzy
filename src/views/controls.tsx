import type { PropsWithChildren } from "hono/jsx";
import { hasText } from "../utils";

const BUTTON_BASE = [
	"px-2 py-1",
	"rounded",
	"transition-colors duration-200 ease",
	"text-center",
	"border",
	"cursor-pointer",
];

const BUTTON_VARIANTS = {
	primary:
		"bg-base-900 hover:bg-base-800 active:bg-base-850 border-base-900 text-paper dark:bg-base-900 dark:hover:bg-base-800 dark:active:bg-base-850 dark:border-base-900",
	secondary:
		"bg-paper hover:bg-base-150 active:bg-base-100 border-base-100 dark:bg-base-900 dark:hover:bg-base-800 dark:active:bg-base-850 dark:border-base-900",
};

type ButtonProps = PropsWithChildren<{
	type?: "button" | "submit" | "reset" | "link";
	href?: string;
	extraClasses?: string;
	variant?: keyof typeof BUTTON_VARIANTS;
	[attribute: string]: unknown;
}>;

export const Button = ({
	type = "button",
	href,
	extraClasses = "",
	variant = "secondary",
	children,
	...rest
}: ButtonProps) => {
	const className = [...BUTTON_BASE, BUTTON_VARIANTS[variant], extraClasses]
		.filter(Boolean)
		.join(" ");
	return type === "link" && hasText(href) ? (
		<a class={className} href={href} {...rest}>
			{children}
		</a>
	) : (
		<button
			class={className}
			type={type === "link" ? "button" : type}
			{...rest}
		>
			{children}
		</button>
	);
};

export const Input = ({
	classes = "",
	...props
}: {
	classes?: string;
	[attribute: string]: string | boolean | undefined;
}) => (
	<input
		class={[
			"border border-base-100 dark:border-base-900 rounded block w-full py-1 px-4 transition-colors duration-200 ease",
			classes,
		]
			.filter(Boolean)
			.join(" ")}
		{...props}
	/>
);

function stringToBase64(text: string): string {
	const bytes = new TextEncoder().encode(text);
	return btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(""));
}

/** A link that saves `contents` as `filename` without asking the server again. */
export const DownloadAs = ({
	contents,
	filename,
	children,
	...rest
}: PropsWithChildren<{
	contents: string;
	filename: string;
	[attribute: string]: unknown;
}>) => {
	const type = `text/${filename.endsWith(".md") ? "markdown" : "plain"};charset=utf-8`;
	return (
		<Button
			type="link"
			href={`data:${type};base64,${stringToBase64(contents)}`}
			download={filename}
			{...rest}
		>
			{children}
		</Button>
	);
};
