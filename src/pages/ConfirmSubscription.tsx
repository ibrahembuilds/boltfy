import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CheckCircle, Loader2, MailCheck, XCircle } from "lucide-react";
import { SEO } from "@/components/layout/SEO";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";

type Status = "idle" | "working" | "done" | "expired" | "error";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where the link in a "please confirm your subscription" email leads.
 *
 * It takes a button press: mail scanners open every link in an email, so
 * confirming on page load would confirm people who never clicked anything.
 */
export default function ConfirmSubscription() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get("token") ?? "";
    const [status, setStatus] = useState<Status>(UUID_RE.test(token) ? "idle" : "expired");
    const [sender, setSender] = useState<string | null>(null);

    const confirm = async () => {
        setStatus("working");
        const { data, error } = await supabase.rpc("confirm_subscription", { p_token: token });
        const result = data as { ok?: boolean; sender?: string | null } | null;
        setSender(result?.sender ?? null);
        setStatus(error ? "error" : result?.ok ? "done" : "expired");
    };

    const from = sender ? `from ${sender}` : "from this sender";
    const view = {
        idle: { Icon: MailCheck, tone: "bg-primary/10 text-primary", title: "Confirm your subscription", text: "Press the button to start receiving these emails. You can unsubscribe at any time." },
        working: { Icon: Loader2, tone: "bg-primary/10 text-primary", title: "One moment...", text: "" },
        done: { Icon: CheckCircle, tone: "bg-success/10 text-success", title: "You're subscribed", text: `You'll receive emails ${from}. Every one of them has a link to unsubscribe.` },
        expired: { Icon: XCircle, tone: "bg-destructive/10 text-destructive", title: "This link no longer works", text: "Confirmation links are valid for 7 days. Please fill in the signup form again to get a new one." },
        error: { Icon: XCircle, tone: "bg-destructive/10 text-destructive", title: "That didn't work", text: "Please check your connection and try again." },
    }[status];

    return (
        <main className="min-h-screen flex items-center justify-center p-4 bg-[#f8fafc]">
            <SEO title="Confirm your subscription" noIndex />
            <Card className="max-w-md w-full text-center shadow-2xl">
                <CardContent className="pt-12 pb-12 flex flex-col items-center" aria-live="polite">
                    <div className={`w-20 h-20 rounded-full flex items-center justify-center mb-6 ${view.tone}`}>
                        <view.Icon className={`h-10 w-10 ${status === "working" ? "animate-spin" : ""}`} />
                    </div>
                    <h1 className="text-2xl font-bold text-foreground mb-2">{view.title}</h1>
                    <p className="text-muted-foreground text-sm max-w-[300px]">{view.text}</p>
                    {(status === "idle" || status === "error") && (
                        <Button size="lg" className="mt-6" onClick={confirm}>
                            {status === "idle" ? "Yes, subscribe me" : "Try again"}
                        </Button>
                    )}
                </CardContent>
            </Card>
        </main>
    );
}
