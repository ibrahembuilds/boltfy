import { useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowRight, Check } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { FormDemo } from "@/components/landing/FormDemo";
import { Footer } from "@/components/layout/Footer";
import { PublicHeader } from "@/components/layout/PublicHeader";
import { SEO } from "@/components/layout/SEO";
import { MAX_FORMS, MAX_SUBSCRIBERS } from "@/lib/site";

// Everything on this page is something the product does today. Before adding a
// sentence, find the code behind it. No ratings, customer names or quotes
// unless a real person gave them and agreed to it.

const subscribers = MAX_SUBSCRIBERS.toLocaleString("en");

const parts = [
  {
    title: "Build the form",
    text: "Drag the questions into order, pick the colours and the typeface, add your logo. The preview is the same form your visitors get.",
    points: ["Text, email, phone, number, date, choice and checkbox questions", "Share it as a link, or paste it into your website", "A warning when your colours are hard to read"],
    image: "editor",
    alt: "The form editor: name, address and description of the form on the left, its questions on the right",
  },
  {
    title: "Read the answers",
    text: "Every response lands in one table, each answer next to its question.",
    points: ["Search through all answers", "An email when somebody fills in your form", "Take everything with you as CSV, or save a PDF"],
    image: "responses",
    alt: "The responses to a form, with sample data",
  },
  {
    title: "Write to the people who signed up",
    text: "Turn on one switch and a form adds people to your subscribers. Then send them a newsletter.",
    points: ["Put an email together from blocks, or type plain text", "Preview it, send yourself a test, then send it to everybody", "If sending is interrupted, continue with the people who are left"],
    image: "campaign",
    alt: "Writing a campaign that greets each subscriber by first name",
  },
];

const respect = [
  { title: "Leaving takes one click", text: "Every campaign has an unsubscribe link, and the headers behind the unsubscribe button in mail apps." },
  { title: "Gone means gone", text: "Someone who unsubscribed is skipped, even if their address is imported again later." },
  { title: "Ask first, if you like", text: "With double opt-in, people join the list only after confirming by email." },
];

const questions = [
  {
    q: "What does it cost?",
    a: `Nothing. There is one plan, it is free, and it does not ask for a card. An account can hold ${MAX_FORMS} forms and ${subscribers} subscribers.`,
  },
  {
    q: "What can it not do?",
    a: "Forms have no file uploads, payments or questions that depend on earlier answers. There are no webhooks or connections to other apps, and forms live on our address, not on a domain of your own.",
  },
  {
    q: "Which address do newsletters come from?",
    a: "From Boltfy's address, with your own name as the sender. Replies go to the address you enter in Settings.",
  },
  {
    q: "Who can read the responses to my form?",
    a: "Your account. The database itself checks on every request that a response belongs to the account asking for it.",
  },
  {
    q: "Is it GDPR compliant?",
    a: "No tool can make that promise for you, because it depends on what you collect and why. Boltfy helps with confirmation by email, an unsubscribe link in every campaign, export, and deletion of single responses, subscribers or your whole account.",
  },
  {
    q: "Can I leave and take my data with me?",
    a: "Yes. Responses and subscribers export as CSV, and you can delete your account in Settings.",
  },
];

function Screenshot({ name, alt, eager }: { name: string; alt: string; eager?: boolean }) {
  return (
    <img
      src={`/screenshots/${name}.webp`}
      alt={alt}
      width={1280}
      height={800}
      loading={eager ? "eager" : "lazy"}
      className="h-auto w-full rounded-xl border border-border shadow-xl shadow-slate-900/5"
    />
  );
}

export default function LandingPage() {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SEO
        title="Boltfy: forms and newsletters in one place"
        description="Build a form, share it or embed it on your website, and send newsletters to the people who sign up. Free, no code needed."
      />
      <PublicHeader />

      <main className="flex-1">
        <section className="px-4 pb-20 pt-16 sm:px-6 sm:pt-24">
          <div className="mx-auto max-w-6xl">
            <h1 className="max-w-3xl text-balance text-5xl font-bold leading-[1.05] tracking-tight sm:text-6xl">Forms that fill your mailing list</h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted-foreground sm:text-xl">
              Make a form, share the link or put it on your website, and send newsletters to the people who signed up. No code, all in one place.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Button asChild size="lg" className="gap-2">
                <Link to="/signup">
                  Create a free account
                  <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
              <Button asChild size="lg" variant="outline">
                <Link to="/#demo">Try a form first</Link>
              </Button>
            </div>
            <p className="mt-5 text-sm text-muted-foreground">
              Free, without a card. Up to {MAX_FORMS} forms and {subscribers} subscribers.
            </p>
            <div className="mt-14">
              <Screenshot name="preview" alt="The preview of a signup form for baking workshops, in the form editor" eager />
            </div>
          </div>
        </section>

        <section id="demo" className="scroll-mt-16 border-y border-border bg-muted/40 px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Change this form, then fill it in</h2>
            <p className="mb-12 mt-3 max-w-2xl text-lg text-muted-foreground">It is the same form component your visitors would use.</p>
            <FormDemo />
          </div>
        </section>

        <section id="features" className="scroll-mt-16 px-4 py-20 sm:px-6 sm:py-28">
          <div className="mx-auto max-w-6xl space-y-24">
            {parts.map((part, i) => (
              <div key={part.title} className="grid items-center gap-10 lg:grid-cols-[2fr_3fr] lg:gap-16">
                <div className={i % 2 ? "lg:order-2" : undefined}>
                  <h2 className="text-3xl font-bold tracking-tight">{part.title}</h2>
                  <p className="mt-4 text-lg leading-relaxed text-muted-foreground">{part.text}</p>
                  <ul className="mt-6 space-y-3">
                    {part.points.map((point) => (
                      <li key={point} className="flex gap-3">
                        <Check className="mt-1 h-4 w-4 shrink-0 text-primary" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className={i % 2 ? "lg:order-1" : undefined}>
                  <Screenshot name={part.image} alt={part.alt} />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="border-t border-border px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <h2 className="max-w-2xl text-3xl font-bold tracking-tight">Good manners towards the people you write to</h2>
            <div className="mt-10 grid gap-10 md:grid-cols-3">
              {respect.map(({ title, text }) => (
                <div key={title}>
                  <h3 className="text-lg font-semibold">{title}</h3>
                  <p className="mt-2 leading-relaxed text-muted-foreground">{text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="questions" className="scroll-mt-16 border-t border-border px-4 py-20 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <h2 className="text-3xl font-bold tracking-tight">Questions</h2>
            <Accordion type="single" collapsible className="mt-8">
              {questions.map(({ q, a }) => (
                <AccordionItem key={q} value={q}>
                  <AccordionTrigger className="text-left text-lg">{q}</AccordionTrigger>
                  <AccordionContent className="text-base leading-relaxed text-muted-foreground">{a}</AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
            <Button asChild size="lg" className="mt-12 gap-2">
              <Link to="/signup">
                Create a free account
                <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
