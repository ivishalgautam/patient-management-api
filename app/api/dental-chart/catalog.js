"use strict";
// What can be charted on a tooth. Mirrors the findings Dentee offers.
// `surfaces: true` means the finding is recorded on tooth surfaces
// (M mesial, D distal, B buccal/labial, L lingual/palatal, O occlusal/incisal).

export const SURFACES = ["M", "D", "B", "L", "O"];

export const CATEGORIES = [
  {
    key: "condition",
    label: "Tooth condition",
    findings: [
      { key: "missing", label: "Missing tooth", short: "MIS" },
      { key: "implant", label: "Implant", short: "IMP" },
      { key: "periapical_abscess", label: "Periapical abscess", short: "PA" },
    ],
  },
  {
    key: "caries",
    label: "Caries",
    findings: [{ key: "caries", label: "Caries", short: "C", surfaces: true }],
  },
  {
    key: "fracture",
    label: "Fracture",
    findings: [
      { key: "root", label: "Root fracture", short: "FX-R" },
      { key: "crown", label: "Crown fracture", short: "FX-C" },
      { key: "cervical", label: "Cervical fracture", short: "FX-CV" },
      { key: "incisal", label: "Incisal fracture", short: "FX-I" },
    ],
  },
  {
    key: "restoration",
    label: "Restoration",
    findings: [
      { key: "crown", label: "Crown", short: "CR" },
      { key: "bridge", label: "Bridge", short: "BR" },
      { key: "defective_crown", label: "Defective crown", short: "DCR" },
      { key: "amalgam", label: "Amalgam", short: "AM", surfaces: true },
      { key: "composite", label: "Composite", short: "CO", surfaces: true },
      { key: "gic", label: "GIC", short: "GIC", surfaces: true },
    ],
  },
  {
    key: "endodontic",
    label: "Endodontic",
    findings: [
      { key: "root_canal", label: "Root canal treated", short: "RCT" },
      { key: "improper_obturation", label: "Improper obturation", short: "IO" },
      { key: "post_core", label: "Post and core", short: "P&C" },
    ],
  },
  {
    key: "extraction",
    label: "Extraction",
    findings: [
      { key: "extracted", label: "Extracted", short: "EXT" },
      { key: "root_piece", label: "Root piece", short: "RP" },
    ],
  },
  {
    key: "denture",
    label: "Denture",
    findings: [
      { key: "rpd", label: "Removable partial denture", short: "RPD" },
      { key: "cast_partial", label: "Cast partial denture", short: "CPD" },
      { key: "complete_denture", label: "Complete denture", short: "CD" },
    ],
  },
];

// FDI tooth numbers: permanent 11-18, 21-28, 31-38, 41-48; primary 51-55 … 81-85.
export const isTooth = (n) => {
  const q = Math.floor(n / 10);
  const t = n % 10;
  return (q >= 1 && q <= 4 && t >= 1 && t <= 8) || (q >= 5 && q <= 8 && t >= 1 && t <= 5);
};

export function findFinding(category, finding) {
  return CATEGORIES.find((c) => c.key === category)?.findings.find((f) => f.key === finding) ?? null;
}
