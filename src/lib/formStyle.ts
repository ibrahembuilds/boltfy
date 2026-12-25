import { useEffect } from "react";
import type { CSSProperties } from "react";

export interface FormField {
  id: string;
  type: "text" | "email" | "tel" | "textarea" | "select" | "date" | "number" | "checkbox";
  label: string;
  placeholder?: string;
  required: boolean;
  options?: string[];
}

export interface FormStyle {
  // Colors
  primaryColor: string;
  backgroundColor: string;
  textColor: string;
  buttonTextColor: string;
  borderColor: string;
  inputBackground: string;

  // Typography
  fontFamily: string;
  titleAlignment: "left" | "center" | "right";
  labelAlignment: "left" | "center" | "right";
  titleFontSize: number;
  labelFontSize: number;
  inputFontSize: number;

  // Layout
  borderRadius: number;
  padding: number;
  spacing: number;

  // Branding
  logoUrl: string;
  logoSize: number;
  showLogo: boolean;

  // Button
  buttonText: string;
  buttonStyle: "solid" | "outline" | "gradient";
  buttonFontSize: number;

  // Form Type (read by the server too, see submit_form)
  isSubscriberForm: boolean;
  doubleOptIn: boolean;

  // Background
  backgroundStyle: "solid" | "gradient" | "pattern";
  gradientDirection: string;
  secondaryColor: string;
}

export const defaultFormStyle: FormStyle = {
  primaryColor: "#6366f1",
  backgroundColor: "#ffffff",
  textColor: "#1e293b",
  buttonTextColor: "#ffffff",
  borderColor: "#e2e8f0",
  inputBackground: "#f8fafc",

  fontFamily: "Inter",
  titleAlignment: "center",
  labelAlignment: "left",
  titleFontSize: 24,
  labelFontSize: 14,
  inputFontSize: 16,

  borderRadius: 12,
  padding: 32,
  spacing: 20,

  logoUrl: "",
  logoSize: 60,
  showLogo: false,

  buttonText: "Submit",
  buttonStyle: "solid",
  buttonFontSize: 16,

  isSubscriberForm: false,
  doubleOptIn: false,

  backgroundStyle: "solid",
  gradientDirection: "to bottom right",
  secondaryColor: "#8b5cf6",
};

/** Google Fonts offered in the builder. Inter is loaded by the app, Georgia comes with the device. */
const WEB_FONTS = ["Roboto", "Poppins", "Montserrat", "Open Sans", "Lato", "Playfair Display"];
export const FORM_FONTS = ["Inter", ...WEB_FONTS, "Georgia"];

/** Load the font a form uses: picking one had no effect unless the visitor had it installed. */
export function useFormFonts(...families: string[]) {
  const wanted = families.filter((f) => WEB_FONTS.includes(f)).join("|");
  useEffect(() => {
    for (const family of wanted ? wanted.split("|") : []) {
      const id = `font-${family.replace(/ /g, "-").toLowerCase()}`;
      if (document.getElementById(id)) continue;
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = `https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:wght@400;700&display=swap`;
      document.head.appendChild(link);
    }
  }, [wanted]);
}

function luminance(hex: string): number | null {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex.trim());
  const full = short ? `#${short.slice(1).map((c) => c + c).join("")}` : hex.trim();
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(full);
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((c) => {
    const v = parseInt(c, 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two #rrggbb colors (1 to 21), or null when one is not such a color. */
export function contrast(a: string, b: string): number | null {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The text color, or a readable one where it would vanish (light text of a dark form on light input boxes). */
export function readableOn(background: string, text: string): string {
  const ratio = contrast(background, text);
  if (ratio === null || ratio >= 3) return text;
  return (contrast(background, "#0f172a") ?? 0) >= (contrast(background, "#ffffff") ?? 0) ? "#0f172a" : "#ffffff";
}

export function formBackground(style: FormStyle): CSSProperties {
  switch (style.backgroundStyle) {
    case "gradient":
      return { background: `linear-gradient(${style.gradientDirection}, ${style.primaryColor}, ${style.secondaryColor})` };
    case "pattern":
      return {
        backgroundColor: style.backgroundColor,
        backgroundImage: `radial-gradient(${style.primaryColor}40 1px, transparent 1px)`,
        backgroundSize: "20px 20px",
      };
    default:
      return { backgroundColor: style.backgroundColor };
  }
}

export function formButton(style: FormStyle): CSSProperties {
  const base = { fontSize: `${style.buttonFontSize}px`, borderRadius: `${style.borderRadius}px` };
  switch (style.buttonStyle) {
    case "outline":
      return { ...base, backgroundColor: "transparent", color: style.primaryColor, border: `2px solid ${style.primaryColor}` };
    case "gradient":
      return {
        ...base,
        background: `linear-gradient(135deg, ${style.primaryColor}, ${style.secondaryColor})`,
        color: style.buttonTextColor,
        border: "none",
      };
    default:
      return { ...base, backgroundColor: style.primaryColor, color: style.buttonTextColor, border: "none" };
  }
}

export function formInput(style: FormStyle, hasError: boolean): CSSProperties {
  return {
    borderRadius: `${style.borderRadius}px`,
    backgroundColor: style.inputBackground,
    borderColor: hasError ? "#ef4444" : style.borderColor,
    color: readableOn(style.inputBackground, style.textColor),
    fontSize: `${style.inputFontSize}px`,
  };
}

/** Prefixed so a field called "website" can never clash with another element's id. */
export const inputIdFor = (fieldId: string) => `f_${fieldId}`;

/** What a stored form contains, whatever shape it was saved in. */
export const readFields = (fields: unknown): FormField[] =>
  Array.isArray(fields) ? (fields as FormField[]).filter((f) => f && typeof f === "object" && typeof f.id === "string") : [];

export const readStyle = (settings: unknown): FormStyle => ({
  ...defaultFormStyle,
  ...((settings as { style?: Partial<FormStyle> } | null)?.style ?? {}),
});

/** Choices of a dropdown: an empty one crashes the select component, a repeated one cannot be told apart. */
export const cleanOptions = (options: string[] | undefined): string[] => [
  ...new Set((options ?? []).map((o) => o.trim()).filter(Boolean)),
];

/** Mistakes in a form that would cost its owner responses. */
export function formProblems(fields: FormField[], style: Pick<FormStyle, "isSubscriberForm">): string[] {
  const problems: string[] = [];
  for (const f of fields) {
    if (f.type === "select" && cleanOptions(f.options).length === 0) problems.push(`“${f.label}” has no options to choose from.`);
    if (!f.label.trim()) problems.push("A question has no label.");
  }
  if (style.isSubscriberForm) {
    const emails = fields.filter((f) => f.type === "email");
    if (emails.length === 0) problems.push("A subscriber form needs an Email field. Without one nobody is added to your list.");
    else if (!emails.some((f) => f.required)) problems.push("The Email field is optional: people who skip it are not added to your list.");
  }
  return problems;
}

/** Colors that are hard to read on each other. 3:1 is the least WCAG accepts, and that only for large text. */
export function colorProblems(style: FormStyle): string[] {
  const hard = (text: string, ...behind: string[]) => behind.some((b) => (contrast(text, b) ?? 21) < 3);
  const problems: string[] = [];
  const background = style.backgroundStyle === "gradient" ? [style.primaryColor, style.secondaryColor] : [style.backgroundColor];
  if (hard(style.textColor, ...background)) problems.push("The text is hard to read on the background. Pick a lighter or darker text colour.");
  const button = style.buttonStyle === "gradient" ? [style.primaryColor, style.secondaryColor] : [style.primaryColor];
  if (style.buttonStyle !== "outline" && hard(style.buttonTextColor, ...button)) {
    problems.push("The button's label is hard to read. Pick another button colour or label colour.");
  }
  return problems;
}

/** Ready-made looks, in the builder and in the demo on the home page. */
export const FORM_PRESETS: { name: string; swatch: string; style: Partial<FormStyle> }[] = [
  {
    name: "Clean White",
    swatch: "#6366f1",
    style: { primaryColor: "#6366f1", buttonTextColor: "#ffffff", backgroundColor: "#ffffff", inputBackground: "#f8fafc", borderColor: "#e2e8f0", textColor: "#1e293b", backgroundStyle: "solid", borderRadius: 12 },
  },
  {
    name: "Dark Mode",
    swatch: "#0f172a",
    style: { primaryColor: "#10b981", buttonTextColor: "#0f172a", backgroundColor: "#0f172a", inputBackground: "#1e293b", borderColor: "#334155", textColor: "#f8fafc", backgroundStyle: "solid", borderRadius: 8 },
  },
  {
    name: "Soft Pink",
    swatch: "#ec4899",
    style: { primaryColor: "#db2777", buttonTextColor: "#ffffff", backgroundColor: "#fdf2f8", inputBackground: "#ffffff", borderColor: "#fbcfe8", textColor: "#831843", backgroundStyle: "solid", borderRadius: 20 },
  },
  {
    name: "Gradient",
    swatch: "linear-gradient(90deg, #4f46e5, #db2777)",
    style: { primaryColor: "#4f46e5", secondaryColor: "#db2777", buttonTextColor: "#ffffff", backgroundColor: "#ffffff", inputBackground: "#ffffff", borderColor: "#e2e8f0", textColor: "#ffffff", backgroundStyle: "gradient", borderRadius: 16 },
  },
];

/**
 * The visitor's name on a signup form: the question that asks for it, not
 * whatever text comes first ("Hi Plumber, ..." after a question about jobs).
 */
export function findName(fields: FormField[], values: Record<string, unknown>): string {
  const text = fields.filter((f) => f.type === "text");
  const asksName = text.filter((f) => /\bname\b/i.test(f.label) && !/company|business|organi[sz]ation|user|domain|file|^\s*last\b/i.test(f.label));
  const field = asksName[0] ?? (text.length === 1 ? text[0] : undefined);
  return field ? String(values[field.id] ?? "").trim().slice(0, 200) : "";
}
