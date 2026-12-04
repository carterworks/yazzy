import { afterAll } from "bun:test";
import { stopContractApp, TEARDOWN_TIMEOUT_MS } from "./harness";

// bun test exits without running "exit" listeners reliably, and a container
// left behind keeps running, so stop the shared app from a global hook.
afterAll(stopContractApp, TEARDOWN_TIMEOUT_MS);
