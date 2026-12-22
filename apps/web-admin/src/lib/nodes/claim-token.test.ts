import { expect, test } from "bun:test";
import { ingestNodeInstallCommand, obsNodeInstallCommand } from "./claim-token";

test("an OBS node installs from the branch its environment runs", () => {
  expect(obsNodeInstallCommand("staging", "https://api.example.com", "tok")).toBe(
    "curl -fsSL https://raw.githubusercontent.com/streamwizard/streamwizard/staging/apps/obs-instance-manager/scripts/install.sh \\\n" +
      "  | sudo bash -s -- --ref=staging --rest-api-url=https://api.example.com --token=tok --start",
  );
});

test("an ingest node installs from the ingest-server repo", () => {
  expect(ingestNodeInstallCommand("https://api.example.com", "tok")).toBe(
    "curl -fsSL https://raw.githubusercontent.com/streamwizard/ingest-server/main/scripts/install.sh \\\n" +
      "  | sudo bash -s -- --rest-api-url=https://api.example.com --token=tok --start",
  );
});
