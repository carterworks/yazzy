import { defineMiddleware } from "astro:middleware";
import { handle } from "./http/handler";

// Astro still runs this for its catch-all route; every request goes to the Effect router.
export const onRequest = defineMiddleware((context) => handle(context.request));
