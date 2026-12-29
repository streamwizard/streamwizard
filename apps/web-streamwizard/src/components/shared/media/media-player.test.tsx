import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MediaPlayer, seekStep } from "./media-player";

test("an arrow key moves a tenth of a short sound, and never more than 5 seconds", () => {
  expect(seekStep(2)).toBe(0.2);
  expect(seekStep(600)).toBe(5);
});

test("has its own controls, and full screen only for a video", () => {
  const video = renderToStaticMarkup(<MediaPlayer kind="video" url="https://cdn.example.com/a.webm" />);
  const audio = renderToStaticMarkup(<MediaPlayer kind="audio" url="https://cdn.example.com/a.mp3" />);
  for (const html of [video, audio]) {
    expect(html).not.toContain("controls=");
    for (const label of ["Play", "Position", "Turn the sound off", "Volume"]) expect(html).toContain(`aria-label="${label}"`);
  }
  expect(video).toContain('aria-label="Full screen"');
  expect(audio).not.toContain("Full screen");
});
