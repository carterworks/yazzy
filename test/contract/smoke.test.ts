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
