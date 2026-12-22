import { afterAll, expect, test } from "bun:test";
import { Avatar } from "@repo/ui";
import { installDom } from "@/lib/test-dom";
import { AuthorAvatarImage } from "./author-avatar-image";

const dom = await installDom();
afterAll(dom.restore);

test("an author's picture is cropped around its focus point", async () => {
  // The picture shows once it has loaded, and nothing loads here.
  window.Image = class {
    complete = true;
    naturalWidth = 8;
    addEventListener() {}
    removeEventListener() {}
  } as never;
  await dom.render(
    <Avatar>
      <AuthorAvatarImage image={{ url: "https://cdn.example/a.png", focus: { x: 20, y: 80 } }} alt="Sam" />
    </Avatar>,
  );
  expect(document.querySelector("img")?.style.objectPosition).toBe("20% 80%");
  await dom.unmount();
});
