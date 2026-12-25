import { useEffect, useRef } from "react";
import { Mail } from "lucide-react";
import { SEO } from "@/components/layout/SEO";
import { PublicHeader } from "@/components/layout/PublicHeader";
import { Footer } from "@/components/layout/Footer";
import { CONTACT_FORM, SUPPORT_EMAIL } from "@/lib/site";

/** A form made in Boltfy itself, so messages arrive like any other response, with a notification. */
function ContactForm() {
    const frame = useRef<HTMLIFrameElement>(null);

    useEffect(() => {
        const onMessage = (e: MessageEvent) => {
            if (frame.current && e.source === frame.current.contentWindow && e.data?.type === "resize") {
                frame.current.style.height = `${e.data.height}px`;
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, []);

    return (
        <iframe
            ref={frame}
            title="Contact form"
            src={`/f/${encodeURIComponent(CONTACT_FORM)}?embed=true`}
            className="mt-10 h-[600px] w-full rounded-xl border border-border"
        />
    );
}

export default function Contact() {
    return (
        <div className="flex min-h-screen flex-col bg-background">
            <SEO title="Contact" description="How to reach the people behind Boltfy." />
            <PublicHeader />
            <main className="flex-1 px-4 py-16 sm:px-6 sm:py-24">
                <div className="mx-auto max-w-2xl">
                    <h1 className="text-4xl font-bold tracking-tight text-foreground">Contact</h1>
                    <p className="mt-4 text-lg leading-relaxed text-muted-foreground">
                        Questions, problems and ideas are welcome. If something does not work, tell us which form or campaign it is about and what you saw.
                    </p>
                    <a
                        href={`mailto:${SUPPORT_EMAIL}`}
                        className="mt-8 inline-flex items-center gap-3 rounded-lg border border-border bg-card px-5 py-4 font-medium text-foreground transition-colors hover:border-primary/50"
                    >
                        <Mail className="h-5 w-5 text-primary" />
                        {SUPPORT_EMAIL}
                    </a>
                    {CONTACT_FORM && <ContactForm />}
                </div>
            </main>
            <Footer />
        </div>
    );
}
