import { Layer } from "effect";
import * as Otlp from "effect/observability/Otlp";
import * as OtlpSerialization from "effect/observability/OtlpSerialization";
import pkg from "../../package.json" with { type: "json" };

/**
 * Exports spans, metrics and logs over OTLP when the standard
 * `OTEL_EXPORTER_OTLP_*` and `OTEL_*_EXPORTER` variables ask for it; with none
 * set it exports nothing.
 */
export const Observability = Otlp.layerFromConfig({
	resource: { serviceName: pkg.name, serviceVersion: pkg.version },
}).pipe(Layer.provide(OtlpSerialization.layerJson));
