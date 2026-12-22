import { terrainHeights } from "@/lib/minecraft/pixels";

// A stepped skyline of blocks under the /minecraft-challenges headline, in
// wizard purple at low opacity: the top block of each column a little
// brighter, like grass on dirt, minus the green. Fixed seed, so it is the
// same skyline for every visitor. Decorative.

const COLUMNS = 72;
const MAX_HEIGHT = 5;

export function PixelHorizon({ className }: { className?: string }) {
  const heights = terrainHeights("minecraft-challenges", COLUMNS, MAX_HEIGHT);
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${COLUMNS} ${MAX_HEIGHT}`}
      preserveAspectRatio="xMidYMax slice"
      shapeRendering="crispEdges"
      className={className}
    >
      {heights.map((height, x) => (
        <g key={x}>
          <rect x={x} y={MAX_HEIGHT - height} width="1" height="1" fill="var(--color-three)" opacity="0.34" />
          {height > 1 && (
            <rect
              x={x}
              y={MAX_HEIGHT - height + 1}
              width="1"
              height={height - 1}
              fill="var(--color-three)"
              opacity={x % 3 === 0 ? 0.12 : 0.08}
            />
          )}
        </g>
      ))}
    </svg>
  );
}
