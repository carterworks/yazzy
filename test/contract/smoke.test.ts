import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { contractApp, firstAnswer } from "./harness";

const app = await contractApp();

describe("the harness", () => {
	test("reaches the app and reads its wide event", async () => {
		const { response, event } = await app.requestWithEvent("/");
		expect(response.status).toBe(200);
		expect(event["http.route"]).toBe("/");
	});

	test.if(app.hasBrowser)(
		"renders a page after its scripts fill in the article count",
		async () => {
			await app.request(app.fixtures.clipPath("/smoke/counted"));
			const count = (await app.request("/api/article-count")).text;
			expect(Number(count)).toBeGreaterThan(0);
			const { document } = parseHTML(await app.render("/"));
			expect(document.body.textContent).toMatch(
				new RegExp(`Article count:\\s*${count}\\b`),
			);
		},
		30_000,
	);
});

describe("the image", () => {
	test.if(app.target === "container")(
		"answers on both IPv4 and IPv6 loopback by default",
		async () => {
			const fresh = app.launch();
			try {
				const first = await firstAnswer(
					`http://127.0.0.1:${fresh.port}/api/article-count`,
					fresh.exited,
				);
				expect(first.status).toBe(200);
				const ipv6 = await fetch(
					`http://[::1]:${fresh.port}/api/article-count`,
				).then(
					(response) => String(response.status),
					(error: unknown) => String(error),
				);
				expect(ipv6).toBe("200");
			} finally {
				fresh.stop();
			}
		},
		90_000,
	);
});
