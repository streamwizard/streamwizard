import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MediaUse, UserAsset } from "@/types/media";
import { deleteDescription, MediaUseList } from "./delete-files-dialog";

const MAIN: MediaUse = { kind: "overlay", name: "Main", href: "/dashboard/overlays/1/edit", assetIds: ["a"] };
const FILES = ["a", "b"].map((id) => ({ id, file_name: `${id}.png` }) as UserAsset);

test("a check that failed doesn't say the file is unused", () => {
  expect(deleteDescription({ state: "failed" }, true)).toStartWith("Couldn't check what uses it.");
  expect(deleteDescription({ state: "ready", uses: [] }, true)).toStartWith("None of your overlays");
  expect(deleteDescription({ state: "ready", uses: [MAIN] }, false)).toBe(
    "Still used in 1 place, which will lose them. This can't be undone.",
  );
});

test("lists the places, with the file only when there is more than one", () => {
  const list = (files: UserAsset[]) => renderToStaticMarkup(<MediaUseList uses={[MAIN]} files={files} />);
  expect(list(FILES)).toContain("Overlay, uses a.png");
  expect(list(FILES.slice(0, 1))).not.toContain("a.png");
  expect(list(FILES)).toContain('href="/dashboard/overlays/1/edit"');
});
