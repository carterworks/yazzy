const copyButton = document.getElementById("copy-markdown");
const markdownContent =
	document.getElementById("obsidian-script")?.dataset.markdownContent;
if (copyButton && markdownContent) {
	copyButton.addEventListener("click", () => {
		navigator.clipboard.writeText(markdownContent);
	});
}

// The summary can take seconds, so the page arrives first and fetches it.
const summarySlot = document.getElementById("ai-summary");
if (summarySlot) {
	fetch(summarySlot.dataset.src)
		.then((response) => response.text())
		.then((html) => {
			summarySlot.outerHTML = html;
		})
		.catch(() => summarySlot.remove());
}
