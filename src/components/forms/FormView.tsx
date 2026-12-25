import type { CSSProperties, FormEvent, ReactNode } from "react";
import { Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cleanOptions, formBackground, formButton, formInput, inputIdFor, useFormFonts, type FormField, type FormStyle } from "@/lib/formStyle";

export type FormValues = Record<string, string | boolean>;

interface Props {
  name: string;
  description?: string | null;
  fields: FormField[];
  style: FormStyle;
  values: FormValues;
  errors?: Record<string, string>;
  onChange: (fieldId: string, value: string | boolean) => void;
  onSubmit: (e: FormEvent) => void;
  submitting?: boolean;
  /** In the editor: clicking a part selects it, nothing can be filled in. */
  onSelect?: (part: string | null) => void;
  /** Extra inputs inside the <form> (honeypot). */
  children?: ReactNode;
  containerStyle?: CSSProperties;
  /** 1 on a page of its own, lower where the form is part of another page. */
  headingLevel?: 1 | 2 | 3;
}

/** What the browser can fill in for the visitor. */
function autoComplete(field: FormField): string | undefined {
  if (field.type === "email") return "email";
  if (field.type === "tel") return "tel";
  if (field.type === "text" && /^(full |your )?name$/i.test(field.label.trim())) return "name";
  return undefined;
}

/** The form as visitors see it. The editor's preview uses the same component, so what you design is what they get. */
export function FormView({ name, description, fields, style, values, errors = {}, onChange, onSubmit, submitting, onSelect, children, containerStyle, headingLevel = 1 }: Props) {
  const Heading = `h${headingLevel}` as const;
  useFormFonts(style.fontFamily);

  const selectable = (part: string, className = "") =>
    onSelect
      ? {
          className: `${className} cursor-pointer rounded-lg outline-2 outline-offset-4 outline-blue-400 hover:outline-dashed [&_*]:pointer-events-none`,
          onClick: (e: React.MouseEvent) => {
            e.stopPropagation();
            onSelect(part);
          },
        }
      : { className };

  const renderField = (field: FormField) => {
    const id = inputIdFor(field.id);
    const error = errors[field.id];
    const inputStyle = formInput(style, !!error);
    const common = {
      id,
      required: field.required,
      "aria-invalid": !!error,
      "aria-describedby": error ? `${id}_error` : undefined,
    };
    const ring = error ? "ring-2 ring-red-200" : "";

    switch (field.type) {
      case "textarea":
        return (
          <Textarea
            {...common}
            placeholder={field.placeholder}
            value={String(values[field.id] || "")}
            onChange={(e) => onChange(field.id, e.target.value)}
            style={inputStyle}
            rows={4}
            className={ring}
          />
        );
      case "select": {
        const { required, ...rest } = common;
        return (
          <Select value={String(values[field.id] || "")} onValueChange={(value) => onChange(field.id, value)}>
            <SelectTrigger {...rest} aria-required={required} style={inputStyle} className={`h-12 ${ring}`}>
              <SelectValue placeholder={field.placeholder || "Select an option..."} />
            </SelectTrigger>
            <SelectContent>
              {cleanOptions(field.options).map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      }
      case "checkbox":
        return (
          <div className="flex items-start gap-3">
            <Checkbox
              {...common}
              checked={Boolean(values[field.id])}
              onCheckedChange={(checked) => onChange(field.id, checked === true)}
              className="mt-0.5"
              style={{ borderColor: error ? "#ef4444" : style.primaryColor, backgroundColor: values[field.id] ? style.primaryColor : undefined }}
            />
            <label htmlFor={id} className="cursor-pointer leading-snug" style={{ color: style.textColor, fontSize: `${style.labelFontSize}px` }}>
              {field.label}
              {field.required && <span className="text-red-500 ml-1">*</span>}
            </label>
          </div>
        );
      default:
        return (
          <Input
            {...common}
            type={field.type}
            step={field.type === "number" ? "any" : undefined}
            autoComplete={autoComplete(field)}
            placeholder={field.placeholder}
            value={String(values[field.id] || "")}
            onChange={(e) => onChange(field.id, e.target.value)}
            style={inputStyle}
            className={`h-12 ${ring}`}
          />
        );
    }
  };

  return (
    <div
      className="shadow-2xl"
      style={{
        ...formBackground(style),
        borderRadius: `${style.borderRadius}px`,
        padding: `${style.padding}px`,
        fontFamily: `"${style.fontFamily}", system-ui, sans-serif`,
        ...containerStyle,
      }}
      onClick={onSelect ? () => onSelect(null) : undefined}
    >
      {style.showLogo && style.logoUrl && (
        <div {...selectable("branding", "mb-6")} style={{ textAlign: style.titleAlignment }}>
          <img
            key={style.logoUrl}
            src={style.logoUrl}
            alt=""
            className="max-w-full object-contain"
            style={{ height: style.logoSize, display: "inline-block" }}
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
          />
        </div>
      )}

      <div {...selectable("settings", "mb-8")} style={{ textAlign: style.titleAlignment }}>
        <Heading className="font-bold mb-2 leading-tight break-words" style={{ color: style.textColor, fontSize: `${style.titleFontSize}px` }}>
          {name}
        </Heading>
        {description && (
          <p className="opacity-75 whitespace-pre-line break-words" style={{ color: style.textColor, fontSize: `${style.labelFontSize + 2}px` }}>
            {description}
          </p>
        )}
      </div>

      {/* noValidate: our own messages, next to the question, instead of the browser's. */}
      <form onSubmit={onSubmit} noValidate className="flex flex-col" style={{ gap: `${style.spacing}px` }}>
        {children}
        {fields.map((field) => (
          <div key={field.id} {...selectable(field.id, "space-y-2")}>
            {field.type !== "checkbox" && (
              <Label
                htmlFor={inputIdFor(field.id)}
                className="block font-medium leading-snug"
                style={{ color: style.textColor, textAlign: style.labelAlignment, fontSize: `${style.labelFontSize}px` }}
              >
                {field.label}
                {field.required && <span className="text-red-500 ml-1">*</span>}
              </Label>
            )}
            {renderField(field)}
            {errors[field.id] && (
              <p id={`${inputIdFor(field.id)}_error`} className="text-xs text-red-500">
                {errors[field.id]}
              </p>
            )}
          </div>
        ))}

        <div {...selectable("style")}>
          <Button
            type={onSelect ? "button" : "submit"}
            className="w-full h-auto min-h-12 whitespace-normal font-medium mt-4 transition-transform hover:scale-[1.01] active:scale-[0.99]"
            style={formButton(style)}
            disabled={submitting}
          >
            {submitting ? (
              <>
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                Submitting...
              </>
            ) : (
              <>
                {style.buttonText || "Submit"}
                <Send className="ml-2 h-4 w-4" />
              </>
            )}
          </Button>
        </div>

        {style.isSubscriberForm && (
          <p className="text-xs text-center opacity-70" style={{ color: style.textColor }}>
            By submitting you join our mailing list. You can unsubscribe at any time.
          </p>
        )}
      </form>
    </div>
  );
}
