import { describe, expect, test } from "bun:test";
import { contractApp, firstAnswer } from "./harness";

const app = await contractApp();

describe("starting up", () => {
	// A woken machine gets its first request as soon as the port accepts.
	test.if(app.canLaunch)(
		"answers the very first request it accepts",
		async () => {
			const fresh = app.launch();
			try {
				const response = await firstAnswer(
					`http://127.0.0.1:${fresh.port}/api/article-count`,
					fresh.exited,
				);
				expect(response.status).toBe(200);
				expect(await response.text()).toBe("0");
			} finally {
				fresh.stop();
			}
		},
		90_000,
	);
});
