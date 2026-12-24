import { expect, test } from "bun:test";
import { listSteps } from "@repo/workflows/catalog/registry";
import { renderToStaticMarkup } from "react-dom/server";
import { StepIcon } from "./step-icon";

test("every step in the catalog has its own icon", () => {
  const unknown = renderToStaticMarkup(<StepIcon name="no-such-icon" />);
  const without = listSteps().filter((step) => renderToStaticMarkup(<StepIcon name={step.icon} />) === unknown);
  expect(without.map((step) => step.type)).toEqual([]);
});
