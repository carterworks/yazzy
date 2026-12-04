import type { APIRoute } from "astro";
import { Stream } from "effect";
import { run } from "../../app/runtime";
import { snapshotDatabase } from "../../db/snapshot";
import { event, facet } from "../../services/telemetry";

type DumpFields = { source: "memory" | "file"; bytes: number };
const telemetry = facet<DumpFields>("dump");

export const GET: APIRoute = async () => {
	try {
		const snapshot = await telemetry.time("snapshot", () =>
			run(snapshotDatabase),
		);
		telemetry.set({ source: snapshot.source, bytes: snapshot.bytes });
		const filename = `yazzy-dump-${new Date().toISOString()}.sqlite3`;
		return new Response(Stream.toReadableStream(snapshot.stream), {
			headers: {
				"Content-Type": "application/vnd.sqlite3",
				"Content-Disposition": `attachment; filename=${filename}`,
				"Content-Length": snapshot.bytes.toString(),
			},
		});
	} catch (error) {
		event.error(error);
		return new Response(`Database dump failed: ${error}`, { status: 500 });
	}
};
