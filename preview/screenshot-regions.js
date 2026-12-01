function detectRegions(pixels, width, height) {
  const size = 8;
  const columns = Math.floor(width / size);
  const rows = Math.floor(height / size);
  const tiles = new Uint8Array(columns * rows);
  const light = new Uint8Array(width * height);
  for (let i = 0; i < light.length; i += 1) {
    const p = 3 * i;
    light[i] = (pixels[p] * 2 + pixels[p + 1] * 5 + pixels[p + 2]) / 8;
  }
  const inset = Math.min(13, Math.round(height * 0.025));
  for (let row = 0; row < rows; row += 1) {
    if (row * size < inset || (row + 1) * size > height - inset) continue;
    for (let col = 0; col < columns; col += 1) {
      let colored = 0, mid = 0, sum = 0, squares = 0, edge = 0;
      for (let y = row * size; y < (row + 1) * size; y += 1) {
        for (let x = col * size; x < (col + 1) * size; x += 1) {
          const i = y * width + x, p = 3 * i, l = light[i];
          const high = Math.max(pixels[p], pixels[p + 1], pixels[p + 2]);
          const low = Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
          if (high - low >= 21 && high > 34) colored += 1;
          if (l > 30 && l < 228) mid += 1;
          sum += l; squares += l * l;
          if (x > col * size) edge += Math.abs(l - light[i - 1]);
          if (y > row * size) edge += Math.abs(l - light[i - width]);
        }
      }
      const variance = squares / 64 - (sum / 64) ** 2;
      if ((colored >= 18 && (variance > 22 || edge > 270)) ||
          (mid >= 43 && variance > 100 && edge > 380)) tiles[row * columns + col] = 1;
    }
  }
  const regions = [];
  for (let start = 0; start < tiles.length; start += 1) {
    if (!tiles[start]) continue;
    const pending = [start];
    tiles[start] = 0;
    let left = columns, right = 0, top = rows, bottom = 0;
    for (let i = 0; i < pending.length; i += 1) {
      const at = pending[i], x = at % columns, y = Math.floor(at / columns);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      const neighbors = [x > 0 ? at - 1 : -1, x < columns - 1 ? at + 1 : -1, at - columns, at + columns];
      for (const next of neighbors) {
        if (!tiles[next]) continue;
        tiles[next] = 0;
        pending.push(next);
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (w * size < width * 0.21 || h * size < Math.max(30, width * 0.16) ||
        w * h * size * size < width * height * 0.024 || pending.length < w * h * 0.43) continue;
    regions.push({
      left: Math.round(100 * left * size / width),
      top: Math.round(100 * top * size / height),
      right: Math.round(100 * (right + 1) * size / width),
      bottom: Math.round(100 * (bottom + 1) * size / height),
      score: pending.length,
    });
  }
  return regions.sort((a, b) => b.score - a.score).slice(0, 6)
    .map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
}

if (typeof module === 'object') module.exports = detectRegions;
else globalThis.StellarDetectRegions = detectRegions;
