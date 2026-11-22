/** Great-circle distance in metres between (lat1, lon1) and (lat2, lon2). */
export const distanceM = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
) => {
  const r = 6371000;
  const rad = (n: number) => (n * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const q =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(q)));
};

/** Upper median; reduces the influence of isolated GPS outliers. */
export const median = (xs: number[]) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
};

type Vec = [number, number, number];
const EARTH_R = 6371000;
const toVec = (lat: number, lon: number): Vec => {
  const la = (lat * Math.PI) / 180;
  const lo = (lon * Math.PI) / 180;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
};
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Shortest distance in metres from point P to the great-circle segment A→B
 * (cross-track distance, clamped to the segment's end points).
 */
export const distanceToSegmentM = (
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
) => {
  const endpoints = Math.min(
    distanceM(pLat, pLon, aLat, aLon),
    distanceM(pLat, pLon, bLat, bLon),
  );
  const a = toVec(aLat, aLon);
  const b = toVec(bLat, bLon);
  const p = toVec(pLat, pLon);
  const n = cross(a, b);
  const len = Math.hypot(n[0], n[1], n[2]);
  if (len < 1e-12) return endpoints; // A and B coincide (or are antipodal)
  const nn: Vec = [n[0] / len, n[1] / len, n[2] / len];
  const side = dot(p, nn);
  // Foot of the perpendicular on the great circle; it must lie between A and B.
  const q: Vec = [p[0] - side * nn[0], p[1] - side * nn[1], p[2] - side * nn[2]];
  if (dot(cross(a, q), nn) >= 0 && dot(cross(q, b), nn) >= 0)
    return Math.min(endpoints, EARTH_R * Math.asin(Math.min(1, Math.abs(side))));
  return endpoints;
};

/** Shortest distance in metres from a point to an ordered polyline (e.g. a bus route). */
export const distanceToPolylineM = (
  lat: number,
  lon: number,
  points: ReadonlyArray<{ latitude: number; longitude: number }>,
) => {
  if (!points.length) return Infinity;
  if (points.length === 1) return distanceM(lat, lon, points[0].latitude, points[0].longitude);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    best = Math.min(
      best,
      distanceToSegmentM(lat, lon, a.latitude, a.longitude, b.latitude, b.longitude),
    );
  }
  return best;
};
