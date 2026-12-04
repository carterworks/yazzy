import { describe, expect, test } from "bun:test";
import { contractApp } from "./harness";

const app = await contractApp();

describe("the harness", () => {
	test("reaches the app and reads its wide event", async () => {
		const { response, event } = await app.requestWithEvent("/");
		expect(response.status).toBe(200);
		expect(event["http.route"]).toBe("/");
	});
});
