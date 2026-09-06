import { useState, useEffect, useRef } from 'react';

/**
 * Interpolates a marker along an OSRM polyline.
 * Returns { lat, lng } that advances each second based on total duration.
 *
 * Usage:
 *   const driverPos = useDriverInterpolation({ polyline, durationMins });
 */

interface Props {
  polyline: Array<[number, number]> | null; // [lng, lat] — OSRM format
  durationMins: number;
  startOffset?: number; // 0..1 — where to start along the route (0 = origin)
}

interface LatLng {
  lat: number;
  lng: number;
}

export const useDriverInterpolation = ({
  polyline,
  durationMins,
  startOffset = 0,
}: Props): LatLng | null => {
  const [position, setPosition] = useState<LatLng | null>(null);
  const progressRef = useRef(startOffset); // 0..1
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!polyline || polyline.length < 2 || durationMins <= 0) return;

    const totalSeconds = durationMins * 60;
    const stepPerSecond = 1 / totalSeconds;

    // Position the driver 2km before pickup initially
    // (we simulate coming toward pickup, then pickup→drop)
    progressRef.current = startOffset;

    // Set initial position
    const initPt = getPointAtProgress(polyline, progressRef.current);
    if (initPt) setPosition(initPt);

    intervalRef.current = setInterval(() => {
      progressRef.current = Math.min(progressRef.current + stepPerSecond, 1);
      const pt = getPointAtProgress(polyline, progressRef.current);
      if (pt) setPosition(pt);

      if (progressRef.current >= 1) {
        if (intervalRef.current) clearInterval(intervalRef.current);
      }
    }, 1000);

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [polyline, durationMins]);

  return position;
};

// Interpolate along polyline at progress ∈ [0, 1]
function getPointAtProgress(
  polyline: Array<[number, number]>,
  progress: number
): LatLng | null {
  if (!polyline.length) return null;
  if (progress <= 0) return { lng: polyline[0][0], lat: polyline[0][1] };
  if (progress >= 1) {
    const last = polyline[polyline.length - 1];
    return { lng: last[0], lat: last[1] };
  }

  // Compute cumulative distances
  const distances: number[] = [0];
  for (let i = 1; i < polyline.length; i++) {
    distances.push(distances[i - 1] + dist(polyline[i - 1], polyline[i]));
  }
  const totalDist = distances[distances.length - 1];
  const target = totalDist * progress;

  for (let i = 1; i < polyline.length; i++) {
    if (distances[i] >= target) {
      const seg = distances[i] - distances[i - 1];
      const t = seg === 0 ? 0 : (target - distances[i - 1]) / seg;
      return {
        lng: polyline[i - 1][0] + t * (polyline[i][0] - polyline[i - 1][0]),
        lat: polyline[i - 1][1] + t * (polyline[i][1] - polyline[i - 1][1]),
      };
    }
  }

  const last = polyline[polyline.length - 1];
  return { lng: last[0], lat: last[1] };
}

function dist(a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return Math.sqrt(dx * dx + dy * dy);
}
