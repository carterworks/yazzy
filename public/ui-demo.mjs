const THEMES = ["light", "dark", "system"];

function setupDemoToggle() {
	const button = document.getElementById("theme-toggle-demo");
	if (!button) return;

	function currentTheme() {
		const theme = button.getAttribute("data-theme");
		return THEMES.includes(theme) ? theme : "light";
	}

	button.addEventListener("click", () => {
		const next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
		button.setAttribute("data-theme", next);
	});
}

setupDemoToggle();
