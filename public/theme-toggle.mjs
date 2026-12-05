const THEMES = ["system", "light", "dark"];
const LABELS = {
	light: "Current theme: light. Click to switch to dark.",
	dark: "Current theme: dark. Click to switch to system.",
	system: "Current theme: system. Click to switch to light.",
};

function setupThemeToggle() {
	const button = document.getElementById("theme-toggle");
	if (!button) return;

	function applyTheme(theme) {
		const html = document.documentElement;
		html.classList.remove("light", "dark");
		if (theme === "system") {
			const prefersDark = window.matchMedia(
				"(prefers-color-scheme: dark)",
			).matches;
			html.classList.add(prefersDark ? "dark" : "light");
		} else {
			html.classList.add(theme);
		}
		button.setAttribute("data-theme", theme);
		button.setAttribute("aria-label", LABELS[theme]);
		document.cookie = `theme=${theme}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
	}

	function currentTheme() {
		const theme = button.getAttribute("data-theme");
		return THEMES.includes(theme) ? theme : "system";
	}

	button.addEventListener("click", () => {
		const next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
		applyTheme(next);
	});

	window
		.matchMedia("(prefers-color-scheme: dark)")
		.addEventListener("change", () => {
			if (currentTheme() === "system") applyTheme("system");
		});

	applyTheme(currentTheme());
}

setupThemeToggle();
