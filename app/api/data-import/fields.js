"use strict";
// What each import kind understands, and the column headers (Dentee's and
// common spreadsheet ones) that map to each field automatically.

export const KINDS = {
  patients: {
    label: "Patients",
    fields: [
      { key: "case_number", label: "Case no.", aliases: ["case no", "case number", "caseno", "case id", "patient id", "patient no", "reg no", "registration no"] },
      { key: "fullname", label: "Full name", aliases: ["name", "patient name", "full name", "patient"] },
      { key: "first_name", label: "First name", aliases: ["first name", "firstname", "fname"] },
      { key: "last_name", label: "Last name", aliases: ["last name", "lastname", "surname", "lname"] },
      { key: "mobile", label: "Mobile", aliases: ["mobile", "mobile no", "mobile number", "phone", "contact", "contact no", "phone no"] },
      { key: "email", label: "Email", aliases: ["email", "email id", "e-mail", "email address"] },
      { key: "gender", label: "Gender", aliases: ["gender", "sex"] },
      { key: "dob", label: "Date of birth", aliases: ["dob", "date of birth", "birth date", "birthday"] },
      { key: "age", label: "Age", aliases: ["age", "age (years)", "age in years"] },
      { key: "address", label: "Address", aliases: ["address", "street", "flat", "address line"] },
      { key: "city", label: "City", aliases: ["city", "town"] },
      { key: "state", label: "State", aliases: ["state"] },
      { key: "pincode", label: "PIN code", aliases: ["pin", "pincode", "pin code", "zip", "postal code"] },
      { key: "registered_on", label: "Registered on", aliases: ["reg date", "registration date", "registered on", "date", "created on", "added on"] },
      { key: "referral_source", label: "Referred by", aliases: ["reference", "referred by", "referral", "source", "reference source"] },
      { key: "medical_alerts", label: "Medical alerts", aliases: ["medical alert", "medical alerts", "medical history", "alerts"] },
      { key: "occupation", label: "Occupation", aliases: ["occupation", "profession"] },
      { key: "aadhaar", label: "Aadhaar no.", aliases: ["aadhaar", "aadhar", "aadhaar no", "aadhar no", "aadhaar number"] },
    ],
  },
  treatments: {
    label: "Treatments",
    fields: [
      { key: "case_number", label: "Case no.", aliases: ["case no", "case number", "caseno", "patient id", "patient no"] },
      { key: "treatment", label: "Treatment", aliases: ["treatment", "treatment type", "treatment name", "procedure", "service"] },
      { key: "date", label: "Date", aliases: ["date", "treatment date", "start date", "added on"] },
      { key: "cost", label: "Cost", aliases: ["cost", "amount", "total", "net amount", "fees", "price"] },
      { key: "status", label: "Status", aliases: ["status", "treatment status"] },
      { key: "teeth", label: "Teeth", aliases: ["tooth", "teeth", "tooth no", "tooth number"] },
      { key: "notes", label: "Notes", aliases: ["note", "notes", "remarks", "description"] },
    ],
  },
  payments: {
    label: "Payments",
    fields: [
      { key: "case_number", label: "Case no.", aliases: ["case no", "case number", "caseno", "patient id", "patient no"] },
      { key: "date", label: "Date", aliases: ["date", "payment date", "receipt date", "paid on"] },
      { key: "amount", label: "Amount", aliases: ["amount", "paid", "amount paid", "paid amount", "receipt amount", "pay now"] },
      { key: "mode", label: "Mode", aliases: ["mode", "payment mode", "payment method", "method", "pay mode"] },
      { key: "reference", label: "Receipt / bill no.", aliases: ["receipt no", "receipt", "bill no", "invoice no", "invoice", "reference"] },
      { key: "notes", label: "Notes", aliases: ["note", "notes", "remarks"] },
    ],
  },
};

const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// header -> field key, for each header that matches an alias.
export function suggestMapping(kind, headers) {
  const mapping = {};
  const used = new Set();
  for (const field of KINDS[kind].fields) {
    const header = headers.find((h) => !used.has(h) && field.aliases.some((a) => norm(a) === norm(h)));
    if (header) {
      mapping[field.key] = header;
      used.add(header);
    }
  }
  return mapping;
}

// Picks the kind whose fields the headers match best.
export function guessKind(headers) {
  let best = "patients";
  let score = -1;
  for (const kind of Object.keys(KINDS)) {
    const s = Object.keys(suggestMapping(kind, headers)).length - (kind === "patients" ? 0.5 : 0);
    if (s > score) {
      best = kind;
      score = s;
    }
  }
  const h = headers.map(norm);
  if (h.some((x) => x.includes("treatment") || x.includes("procedure"))) return "treatments";
  if (h.some((x) => x.includes("receipt") || x.includes("payment mode") || x === "paid")) return "payments";
  return best;
}
