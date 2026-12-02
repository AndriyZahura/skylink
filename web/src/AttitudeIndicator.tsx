import { horizonTransform, PX_PER_DEG } from "./attitude.ts";
import { fmt } from "./format.ts";

const R = 60; // dial radius in px

export function AttitudeIndicator({ roll, pitch }: { roll: number | null; pitch: number | null }) {
  return (
    <figure className="attitude">
      <svg width={2 * R + 4} height={2 * R + 4} viewBox={`${-R - 2} ${-R - 2} ${2 * R + 4} ${2 * R + 4}`}>
        <defs>
          <clipPath id="dial"><circle r={R} /></clipPath>
        </defs>
        <g clipPath="url(#dial)">
          {/* The moving world: sky, ground, horizon line, pitch marks every 10° */}
          <g transform={horizonTransform(roll, pitch)}>
            <rect x={-3 * R} y={-3 * R} width={6 * R} height={3 * R} fill="#4a90d9" />
            <rect x={-3 * R} y={0} width={6 * R} height={3 * R} fill="#8b5a2b" />
            <line x1={-3 * R} x2={3 * R} y1={0} y2={0} stroke="white" strokeWidth={2} />
            {[-20, -10, 10, 20].map((deg) => (
              <line key={deg} x1={-15} x2={15} y1={-deg * PX_PER_DEG} y2={-deg * PX_PER_DEG}
                stroke="white" strokeWidth={1} />
            ))}
          </g>
        </g>
        {/* The fixed aircraft symbol */}
        <path d="M -35 0 H -10 L 0 8 L 10 0 H 35" fill="none" stroke="#ffd400" strokeWidth={3} />
        <circle r={R} fill="none" stroke="#333" strokeWidth={2} />
      </svg>
      <figcaption>roll {fmt(roll, 1, "°")} · pitch {fmt(pitch, 1, "°")}</figcaption>
    </figure>
  );
}
