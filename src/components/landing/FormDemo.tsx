import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormView, type FormValues } from "@/components/forms/FormView";
import { isEmailAddress } from "@/lib/emailAddress";
import { defaultFormStyle, FORM_PRESETS, type FormField } from "@/lib/formStyle";
import { cn } from "@/lib/utils";

const QUESTIONS: FormField[] = [
  { id: "demo_name", type: "text", label: "Your name", required: false },
  { id: "demo_email", type: "email", label: "Email", placeholder: "you@example.com", required: true },
  { id: "demo_topic", type: "select", label: "What is it about?", required: false, options: ["A question", "A project", "Something else"] },
  { id: "demo_message", type: "textarea", label: "Message", required: false },
];

/** The product's own form component with a few of the builder's controls. Everything stays in the browser. */
export function FormDemo() {
  const [title, setTitle] = useState("Get in touch");
  const [preset, setPreset] = useState(0);
  const [chosen, setChosen] = useState<string[]>(["demo_name", "demo_email", "demo_message"]);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<{ label: string; value: string }[] | null>(null);

  const fields = QUESTIONS.filter((q) => chosen.includes(q.id));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const email = String(values.demo_email ?? "").trim();
    if (!isEmailAddress(email)) {
      setErrors({ demo_email: email ? "Enter an email address like name@example.com" : "This question is required" });
      document.getElementById("f_demo_email")?.focus();
      return;
    }
    setAnswers(fields.map((f) => ({ label: f.label, value: String(values[f.id] ?? "").trim() || "—" })));
    setValues({});
  };

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-14">
      <div className="space-y-7">
        <div className="space-y-2">
          <Label htmlFor="demo-title">Title</Label>
          <Input id="demo-title" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-foreground">Questions</legend>
          {QUESTIONS.map((q) => (
            <label key={q.id} className="flex items-center gap-3 text-sm text-foreground">
              <Checkbox
                checked={chosen.includes(q.id)}
                disabled={q.required}
                onCheckedChange={(on) => setChosen((now) => (on ? [...now, q.id] : now.filter((id) => id !== q.id)))}
              />
              {q.label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend className="mb-3 text-sm font-medium text-foreground">Look</legend>
          <div className="grid grid-cols-2 gap-2">
            {FORM_PRESETS.map((p, i) => (
              <Button
                key={p.name}
                type="button"
                variant="outline"
                aria-pressed={preset === i}
                onClick={() => setPreset(i)}
                className={cn("justify-start gap-2", preset === i && "border-primary ring-1 ring-primary")}
              >
                <span className="h-4 w-4 shrink-0 rounded-full border border-border" style={{ background: p.swatch }} />
                {p.name}
              </Button>
            ))}
          </div>
        </fieldset>
        <p className="text-sm text-muted-foreground">Nothing you type here is sent or saved.</p>
      </div>

      <div>
        {answers ? (
          <div role="status" className="rounded-xl border border-border bg-card p-6 sm:p-8">
            <h3 className="text-lg font-semibold text-foreground">The response, as you would see it</h3>
            <dl className="mt-5 divide-y divide-border border-y border-border text-sm">
              {answers.map(({ label, value }) => (
                <div key={label} className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr]">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="whitespace-pre-line break-words text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
            <Button variant="outline" className="mt-6" onClick={() => setAnswers(null)}>
              Back to the form
            </Button>
          </div>
        ) : (
          <FormView
            name={title.trim() || "Untitled form"}
            headingLevel={3}
            fields={fields}
            style={{ ...defaultFormStyle, ...FORM_PRESETS[preset].style, buttonText: "Send" }}
            values={values}
            errors={errors}
            onChange={(id, value) => {
              setValues((now) => ({ ...now, [id]: value }));
              setErrors({});
            }}
            onSubmit={submit}
          />
        )}
      </div>
    </div>
  );
}
