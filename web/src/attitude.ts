// Artificial horizon math. The aircraft symbol stays fixed; the horizon moves instead,
// the way the real world looks from the cockpit.
export const PX_PER_DEG = 3;
const MAX_PITCH = 30; // beyond this the horizon would leave the dial

export function horizonTransform(roll_deg: number | null, pitch_deg: number | null): string {
  const roll = roll_deg ?? 0;
  const pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch_deg ?? 0));
  // Roll right (right wing down) -> the world turns left: negative rotation.
  // Nose up -> the horizon drops: positive y in SVG is down.
  // rotate first, so the pitch shift happens along the tilted vertical.
  return `rotate(${-roll}) translate(0 ${pitch * PX_PER_DEG})`;
}
