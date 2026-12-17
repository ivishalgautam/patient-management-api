"use strict";
// Builds a signature image from pen strokes drawn in the apps, so the server
// never stores SVG markup it didn't write. Points are in a width x height box.

export function strokesToDataUrl({ width, height, strokes }) {
  const r = (n) => Math.round(n * 10) / 10;
  const paths = strokes
    .map((points) => {
      if (points.length === 1) {
        const [x, y] = points[0];
        return `<circle cx="${r(x)}" cy="${r(y)}" r="1.4" fill="#111827"/>`;
      }
      const d = points.map(([x, y], i) => `${i ? "L" : "M"}${r(x)} ${r(y)}`).join(" ");
      return `<path d="${d}" fill="none" stroke="#111827" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r(width)} ${r(height)}" width="${r(width)}" height="${r(height)}">${paths}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
