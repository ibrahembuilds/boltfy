import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { CheckCircle, Loader2, MailCheck } from "lucide-react";
import { FormView, type FormValues } from "@/components/forms/FormView";
import { SEO } from "@/components/layout/SEO";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { emailService } from "@/lib/email";
import { isEmailAddress } from "@/lib/emailAddress";
import { findName, formBackground, formButton, inputIdFor, readFields, readStyle, useFormFonts, type FormField } from "@/lib/formStyle";

interface CustomForm {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    fields: Json;
    settings: Json;
}

type Subscription = null | "subscribed" | "confirm" | "invalid_email";

const MIN_FILL_MS = 1500;

const emptyValues = (fields: FormField[]): FormValues =>
    Object.fromEntries(fields.map((f) => [f.id, f.type === "checkbox" ? false : ""]));

/** Store the answers. Falls back to the previous function on a database that has not been updated yet. */
async function submitForm(form: CustomForm, values: FormValues, name: string | null, isSubscriberForm: boolean) {
    const args = { p_form_id: form.id, p_metadata: values as unknown as Json, p_subscriber_name: name };
    const { data, error } = await supabase.rpc("submit_form", args);
    if (!error) {
        const result = data as { submission_id?: string; subscription?: Subscription } | null;
        return { id: result?.submission_id, subscription: result?.subscription ?? null };
    }
    if (error.code !== "PGRST202") throw error; // PGRST202: no such function

    const old = await supabase.rpc("submit_public_form", args);
    if (old.error) throw old.error;
    return { id: old.data ?? undefined, subscription: (isSubscriberForm ? "subscribed" : null) as Subscription };
}

export default function PublicForm() {
    const { slug } = useParams();
    const [searchParams] = useSearchParams();
    const isEmbed = searchParams.get("embed") === "true";
    const { toast } = useToast();
    const [form, setForm] = useState<CustomForm | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [submitting, setSubmitting] = useState(false);
    const [submitted, setSubmitted] = useState<{ subscription: Subscription } | null>(null);
    const [values, setValues] = useState<FormValues>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [honeypot, setHoneypot] = useState("");
    const containerRef = useRef<HTMLDivElement>(null);
    /** When the form became visible. */
    const shownAt = useRef(0);

    const fields = readFields(form?.fields);
    const style = readStyle(form?.settings);
    useFormFonts(style.fontFamily);

    // Embedded: tell the page around us how high the form is.
    useEffect(() => {
        const node = containerRef.current;
        if (!isEmbed || !node) return;
        const observer = new ResizeObserver(() => {
            window.parent.postMessage({ type: "resize", height: Math.ceil(node.getBoundingClientRect().height) + 40 }, "*");
        });
        observer.observe(node);
        return () => observer.disconnect();
    }, [isEmbed, loading, submitted]);

    useEffect(() => {
        if (!slug) return;
        let cancelled = false;

        const load = async () => {
            setLoading(true);
            setLoadFailed(false);

            // get_public_form exposes only what is needed to render and fill the
            // form: no owner id, no notification address. It resolves a slug
            // (or, for older links, a form id).
            const { data, error } = await supabase.rpc("get_public_form", { p_slug: slug });
            if (cancelled) return;

            if (error) console.error("Error fetching form:", error);
            const found = Array.isArray(data) ? data[0] : null;
            setForm(found ?? null);
            setLoadFailed(!!error);
            setValues(emptyValues(readFields(found?.fields)));
            shownAt.current = Date.now();
            setLoading(false);
        };

        load();
        return () => {
            cancelled = true;
        };
    }, [slug, attempt]);

    const validate = () => {
        const found: Record<string, string> = {};
        for (const field of fields) {
            const value = values[field.id];
            const empty = field.type === "checkbox" ? !value : !String(value ?? "").trim();
            if (field.required && empty) {
                found[field.id] = field.type === "checkbox" ? "Please tick this box" : "This field is required";
            } else if (field.type === "email" && !empty && !isEmailAddress(String(value).trim())) {
                found[field.id] = "Please enter a valid email address";
            }
        }
        setErrors(found);
        const first = fields.find((f) => found[f.id]);
        if (first) document.getElementById(inputIdFor(first.id))?.focus();
        return !first;
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!form || submitting) return;
        if (!validate()) return;

        // A hidden field only a bot fills in. Pretend it worked, so it does not learn why.
        if (honeypot) {
            setSubmitted({ subscription: null });
            return;
        }

        setSubmitting(true);
        try {
            // Nobody answers this fast except bots, and people whose browser fills the
            // form in for them. Slow both down; never throw a real answer away.
            const early = MIN_FILL_MS - (Date.now() - shownAt.current);
            if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));

            // The address itself is taken from the form's email field on the server, and
            // whether this form adds subscribers is decided by the form's own settings.
            const name = style.isSubscriberForm ? findName(fields, values) : "";
            const { id, subscription } = await submitForm(form, values, name || null, style.isSubscriberForm);

            // Tells the owner, and mails the visitor a confirmation link if one is due. A
            // failure must never cost the visitor their submission, so this is not awaited.
            if (id) {
                emailService.sendFormNotification(id).catch((error) => {
                    console.error("Failed to send email notification:", error);
                });
            }
            setSubmitted({ subscription });
        } catch (error) {
            toast({
                title: "Your answers were not sent",
                description: (error as { message?: string } | null)?.message || "Please check your connection and try again.",
                variant: "destructive",
            });
        } finally {
            setSubmitting(false);
        }
    };

    const handleChange = (fieldId: string, value: string | boolean) => {
        setValues((prev) => ({ ...prev, [fieldId]: value }));
        setErrors((prev) => {
            if (!prev[fieldId]) return prev;
            const { [fieldId]: _fixed, ...rest } = prev;
            return rest;
        });
    };

    if (loading) {
        return (
            <div
                className={`min-h-screen flex items-center justify-center ${isEmbed ? "bg-transparent" : "bg-background"}`}
                role="status"
                aria-label="Loading form"
            >
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
            </div>
        );
    }

    if (!form) {
        return (
            <div className={`min-h-screen flex items-center justify-center p-4 ${isEmbed ? "bg-transparent" : "bg-background"}`}>
                <SEO title={loadFailed ? "Could not load the form" : "Form not found"} noIndex />
                <Card className={`max-w-md w-full text-center border-border bg-card ${isEmbed ? "shadow-none border-none" : "shadow-2xl"}`}>
                    <CardContent className="pt-12 pb-12 flex flex-col items-center">
                        <h1 className="text-2xl font-bold text-foreground mb-2">{loadFailed ? "Could not load the form" : "Form not found"}</h1>
                        <p className="text-muted-foreground mb-8 text-sm max-w-[280px]">
                            {loadFailed
                                ? "Please check your connection and try again."
                                : "This form doesn't exist or may have been removed by its creator."}
                        </p>
                        {loadFailed ? (
                            <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
                        ) : (
                            !isEmbed && (
                                <Link to="/">
                                    <Button variant="outline">Create your own form</Button>
                                </Link>
                            )
                        )}
                    </CardContent>
                </Card>
            </div>
        );
    }

    const pageClass = `min-h-screen flex items-center justify-center ${isEmbed ? "p-0 bg-transparent" : "py-12 px-4 bg-[#f8fafc]"}`;
    const embedStyle = isEmbed ? { borderRadius: 0, boxShadow: "none" } : undefined;

    if (submitted) {
        const { subscription } = submitted;
        const emailField = fields.find((f) => f.type === "email" && values[f.id]);
        const address = emailField ? String(values[emailField.id]).trim() : "your address";
        const message =
            subscription === "confirm"
                ? `One more step: we've sent an email to ${address}. Click the link in it to join the list.`
                : subscription === "invalid_email"
                  ? `Your answers were sent, but “${address}” is not a valid email address, so you were not added to the list.`
                  : subscription === "subscribed"
                    ? "You're signed up."
                    : "Your response has been submitted.";
        const Icon = subscription === "confirm" ? MailCheck : CheckCircle;
        return (
            <div className={pageClass}>
                <SEO title={form.name} plainTitle noIndex />
                <div
                    className={`${isEmbed ? "w-full" : "max-w-md w-full"} text-center shadow-2xl`}
                    ref={containerRef}
                    role="status"
                    style={{
                        ...formBackground(style),
                        borderRadius: `${style.borderRadius}px`,
                        padding: `${style.padding * 1.5}px`,
                        fontFamily: `"${style.fontFamily}", system-ui, sans-serif`,
                        ...embedStyle,
                    }}
                >
                    <div
                        className="w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6"
                        style={{ backgroundColor: `${style.primaryColor}20` }}
                    >
                        <Icon className="h-10 w-10" style={{ color: style.primaryColor }} />
                    </div>
                    <h1 className="text-2xl font-bold mb-2" style={{ color: style.textColor }}>
                        {subscription === "confirm" ? "Check your inbox" : "Thank you!"}
                    </h1>
                    <p className="opacity-75 break-words" style={{ color: style.textColor }}>
                        {message}
                    </p>
                    {/* Shown to everybody, so it does not reveal who had left before. */}
                    {subscription === "subscribed" && (
                        <p className="mt-3 text-xs opacity-60" style={{ color: style.textColor }}>
                            Left this list before? Then we've sent you an email to confirm that you want to come back.
                        </p>
                    )}
                    <Button
                        onClick={() => {
                            setSubmitted(null);
                            setValues(emptyValues(fields));
                            shownAt.current = Date.now();
                        }}
                        style={formButton(style)}
                        className="h-auto min-h-12 px-8 mt-6"
                    >
                        Submit another response
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className={pageClass}>
            <SEO title={form.name} plainTitle description={form.description || `Fill in “${form.name}”.`} />
            <div className={isEmbed ? "w-full" : "max-w-lg w-full"} ref={containerRef}>
                <FormView
                    name={form.name}
                    description={form.description}
                    fields={fields}
                    style={style}
                    values={values}
                    errors={errors}
                    onChange={handleChange}
                    onSubmit={handleSubmit}
                    submitting={submitting}
                    containerStyle={embedStyle}
                >
                    {/* Honeypot: hidden from sighted users and screen readers,
                        but visible to simple bots that auto-fill every field. */}
                    <div className="absolute -left-[9999px] w-px h-px overflow-hidden" aria-hidden="true">
                        <label htmlFor="hp_website">Leave this empty</label>
                        <input
                            type="text"
                            id="hp_website"
                            name="website"
                            tabIndex={-1}
                            autoComplete="off"
                            data-1p-ignore=""
                            data-lpignore="true"
                            value={honeypot}
                            onChange={(e) => setHoneypot(e.target.value)}
                        />
                    </div>
                </FormView>

                {!isEmbed && (
                    <div className="text-center mt-10">
                        <Link to="/" className="inline-flex items-center gap-2 opacity-70 hover:opacity-100 transition-opacity">
                            <img src="/icon-192.png" alt="" className="w-6 h-6 object-contain" />
                            <span className="text-sm font-medium text-slate-600">
                                Powered by <span className="font-bold text-slate-700">Boltfy</span>
                            </span>
                        </Link>
                    </div>
                )}
            </div>
        </div>
    );
}
