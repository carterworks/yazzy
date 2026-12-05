fetch("/api/article-count")
	.then((res) => res.text())
	.then((count) => {
		const el = document.getElementById("article-count");
		if (el) el.textContent = count;
	})
	.catch(() => {});
