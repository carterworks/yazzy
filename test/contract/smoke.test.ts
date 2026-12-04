import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { contractApp } from "./harness";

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
	);
});

describe("the image", () => {
	test.if(app.target === "container")(
		"answers on both IPv4 and IPv6 loopback by default",
		async () => {
			const { port } = new URL(app.baseUrl);
			const answers = await Promise.all(
				["127.0.0.1", "[::1]"].map((host) =>
					fetch(`http://${host}:${port}/api/article-count`).then(
						(response) => `${host} ${response.status}`,
						(error: unknown) => `${host} ${String(error)}`,
					),
				),
			);
			expect(answers).toEqual(["127.0.0.1 200", "[::1] 200"]);
		},
	);
});
