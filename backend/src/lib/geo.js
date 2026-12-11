// Distance between two places.
const EARTH_RADIUS_KM = 6371;
export const ROAD_FACTOR = 1.3; // roads are roughly 1.3x longer than a straight line

/** Haversine (great-circle) distance in km, times the road factor, rounded to 2 decimals. */
export function roadKm(lat1, lon1, lat2, lon2) {
  const rad = (d) => (Number(d) * Math.PI) / 180;
  const dLat = rad(lat2) - rad(lat1);
  const dLon = rad(lon2) - rad(lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  const km = 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h)) * ROAD_FACTOR;
  return Math.round(km * 100) / 100;
}
