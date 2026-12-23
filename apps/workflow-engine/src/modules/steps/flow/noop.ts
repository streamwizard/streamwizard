import { flowNoop } from "@repo/workflows/catalog/flow";
import { defineHandler } from "../types";

export const noopHandler = defineHandler(flowNoop, async () => ({ ok: true, message: "Did nothing (test step)" }));
