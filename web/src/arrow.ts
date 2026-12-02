// The drone marker: an arrow pointing up (north), drawn once on a canvas.
// White on transparent, used as an SDF image so the map can color it per drone.
export const ARROW_SIZE = 48;

export function arrowImage(): ImageData {
  const c = document.createElement("canvas");
  c.width = c.height = ARROW_SIZE;
  const ctx = c.getContext("2d")!;
  const s = ARROW_SIZE;
  ctx.fillStyle = "white";
  ctx.beginPath();
  ctx.moveTo(s / 2, 4); // tip
  ctx.lineTo(s - 8, s - 6);
  ctx.lineTo(s / 2, s - 16); // notch at the back
  ctx.lineTo(8, s - 6);
  ctx.closePath();
  ctx.fill();
  return ctx.getImageData(0, 0, s, s);
}
