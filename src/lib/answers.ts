import type { Json } from "@/integrations/supabase/types";
import { isEmailAddress } from "@/lib/emailAddress";
import { readFields, type FormField } from "@/lib/formStyle";

export interface Submission {
  id: string;
  created_at: string;
  form_id: string | null;
  form_name: string | null;
  metadata: Json;
  /** The questions as they were when this was answered. Missing on a database that has not been updated yet. */
  fields?: Json;
}

export interface Answer {
  id: string;
  label: string;
  type?: string;
  value: string;
}

const formatValue = (value: unknown): string => {
  if (value === true) return "Yes";
  if (value === false) return "No";
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
};

/** "firstName" -> "First Name"; the builder's own ids ("field_1767...") say nothing, so "Question 2". */
const labelFromKey = (key: string, index: number) =>
  /^field[-_]?\d+([-_]\d+)?$/i.test(key)
    ? `Question ${index + 1}`
    : key
        .replace(/[-_]+/g, " ")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/(^|\s)\S/g, (c) => c.toUpperCase());

/** The answers of one submission in form order, with the wording of the questions. */
export function readAnswers(submission: Pick<Submission, "metadata" | "fields">, currentFields: FormField[] = []): Answer[] {
  const { metadata } = submission;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const known = [...readFields(submission.fields), ...currentFields].filter((f) => f.id in metadata);
  const byId = new Map<string, { label: string; type?: string }>();
  for (const f of known) if (!byId.has(f.id)) byId.set(f.id, { label: f.label || f.id, type: f.type });

  const ids = [...byId.keys(), ...Object.keys(metadata).filter((id) => !byId.has(id))];
  return ids.map((id, index) => ({
    id,
    label: byId.get(id)?.label ?? labelFromKey(id, index),
    type: byId.get(id)?.type,
    value: formatValue(metadata[id]),
  }));
}

export const findEmail = (answers: Answer[]): string | undefined =>
  answers.find((a) => a.type === "email" && a.value)?.value ?? answers.find((a) => isEmailAddress(a.value.trim()))?.value;

/**
 * One column per question. Questions with the same wording share a column, also
 * across forms; the same wording twice within one form gets a numbered second one.
 */
export function answersTable(submissions: Answer[][]): { headers: string[]; rows: string[][] } {
  const headers: string[] = [];
  const position = new Map<string, number>();
  const cells = submissions.map((answers) => {
    const seen = new Map<string, number>();
    const row = new Map<number, string>();
    for (const { label, value } of answers) {
      const n = (seen.get(label) ?? 0) + 1;
      seen.set(label, n);
      const header = n === 1 ? label : `${label} (${n})`;
      if (!position.has(header)) position.set(header, headers.push(header) - 1);
      row.set(position.get(header)!, value);
    }
    return row;
  });
  return { headers, rows: cells.map((row) => headers.map((_, i) => row.get(i) ?? "")) };
}
