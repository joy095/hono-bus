import { STOP_TYPES } from "../config/constants";
import { isText } from "./text";

export const isFiniteNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export const isLatitude = (v: unknown): v is number =>
  isFiniteNum(v) && v >= -90 && v <= 90;
export const isLongitude = (v: unknown): v is number =>
  isFiniteNum(v) && v >= -180 && v <= 180;

export type StopInput = {
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  stopType?: string;
};

type StopListOptions = {
  /** Minimum number of stops (default 0). */
  min?: number;
  /** Maximum number of stops (default 100). */
  max?: number;
  /** Maximum stop name length. */
  nameMax: number;
  /** Treat `undefined` as valid (guest submissions may omit stops). */
  optional?: boolean;
};

/** Validate an ordered stop list. Coordinates must be supplied as a pair or not at all. */
export function validStops(
  value: unknown,
  { min = 0, max = 100, nameMax, optional = false }: StopListOptions,
): value is StopInput[] {
  if (value === undefined) return optional;
  if (!Array.isArray(value) || value.length < min || value.length > max)
    return false;
  return value.every((s: any) => {
    if (!s || typeof s !== "object" || !isText(s.name, nameMax)) return false;
    const hasLat = s.latitude !== undefined && s.latitude !== null;
    const hasLng = s.longitude !== undefined && s.longitude !== null;
    if (hasLat !== hasLng) return false;
    if (hasLat && !(isLatitude(s.latitude) && isLongitude(s.longitude)))
      return false;
    return s.stopType === undefined || STOP_TYPES.has(s.stopType);
  });
}
