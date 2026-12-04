import { describe, expect, test } from "bun:test";
import { contractApp } from "./harness";

const app = await contractApp();

/** The first HTTP answer from a server that is still starting, however long it takes to accept. */
async function firstAnswer(url: string, exited: Promise<number>) {
	let exitCode: number | undefined;
	void exited.then((code) => {
		exitCode = code;
	});
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		if (exitCode !== undefined) {
			throw new Error(`The app exited with code ${exitCode} before answering`);
		}
		try {
			return await fetch(url, { signal: AbortSignal.timeout(10_000) });
		} catch {
			await Bun.sleep(2);
		}
	}
	throw new Error(`Nothing answered at ${url}`);
}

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
