const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const numberFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });

export const benchmarkDate = "2026-11-01";
export const sampleStart = "2025-01-01";
export const testCodes = ["HBA1C", "HIV_VL", "CREAT", "HGB", "GLU_FAST", "SYS_BP"];
export const medicationCodes = ["SYN_MED_A", "SYN_MED_B", "SYN_MED_C"];

export function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? value + "T00:00:00Z" : value.replace(" ", "T") + (value.includes("T") ? "" : "Z"));
  return Number.isFinite(date.getTime()) ? dateFormat.format(date) : value;
}

export const formatNumber = (value: number) => numberFormat.format(value);
export const titleCase = (value: string) => value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
export const patientName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(" ") || "Unnamed patient";
