import { expect, test } from "bun:test";

test("every image a node runs that isn't ours has a fixed version and checksum", async () => {
  const compose = Bun.YAML.parse(await Bun.file(`${import.meta.dir}/../docker-compose.yml`).text()) as {
    services: Record<string, { image: string }>;
  };
  const images = Object.values(compose.services).map(({ image }) =>
    // `${OBS_INSTANCE_IMAGE:-<image>}`: what a node runs without the setting.
    image.replace(/^\$\{\w+:-(.+)\}$/, "$1"),
  );
  expect(images).toContain("ghcr.io/streamwizard/obs-cloud-container:latest");
  const notOurs = images.filter((image) => !image.startsWith("ghcr.io/streamwizard/"));
  expect(notOurs.length).toBeGreaterThan(0);
  for (const image of notOurs) expect(image).toMatch(/:v?\d[\w.-]*@sha256:[0-9a-f]{64}$/);
});
