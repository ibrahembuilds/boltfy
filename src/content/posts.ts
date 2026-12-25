// The blog. Also read by vite.config.ts to write sitemap.xml, so keep this file
// free of React and of browser-only code.
//
// Text may contain links as [words](https://address). Write only what can be
// checked: name the source of a figure, or leave the figure out.

export type PostBlock = { h: string } | { p: string } | { list: string[] };

export interface BlogPost {
  slug: string;
  title: string;
  excerpt: string;
  /** Last change, YYYY-MM-DD. */
  updated: string;
  category: string;
  image: string;
  body: PostBlock[];
}

export const blogPosts: BlogPost[] = [
  {
    slug: "best-form-builder-for-conversion-optimization-2026",
    title: "How to build a form people finish",
    excerpt: "Fewer questions, real labels, and error messages that help. What to check before you share a form.",
    updated: "2026-12-25",
    category: "Forms",
    image: "https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&q=80&w=800",
    body: [
      { p: "Most advice about forms comes with a percentage attached. We leave those out: how many people finish your form depends on who they are and what you offer. What follows holds for any form, and you can check each point yourself in a few minutes." },
      { h: "Ask only what you will use" },
      { p: "For every question, name the moment you will read the answer. If there is none, delete the question. You can always ask later, once you are in touch." },
      { h: "Give every question a label that stays" },
      { p: "Grey text inside an empty box is an example, not a label: it is gone as soon as someone types. The W3C says so plainly: [placeholder text is not a replacement for labels](https://www.w3.org/WAI/tutorials/forms/instructions/), and screen readers do not treat it as one." },
      { h: "Say what is required before people press the button" },
      { p: "Mark the required questions. If you can, write the word in the label: the W3C's checks note that [an asterisk is often not read out](https://www.w3.org/WAI/test-evaluate/easy-checks/required-fields/) by screen readers." },
      { h: "Make errors useful" },
      { p: "A good message sits next to the question, says what is wrong and how to put it right. The W3C has [a short guide to form messages](https://www.w3.org/WAI/tutorials/forms/notifications/). In Boltfy the message appears under the question, and the first one that needs attention gets the cursor." },
      { h: "Say what happens next" },
      { p: "Tell people whether you will write back, or that they are joining a mailing list. Then keep to it." },
      { h: "Before you share it" },
      { list: ["Fill it in yourself, on a phone.", "Leave a required question empty and read the message.", "Type an address with a mistake in it.", "Check that the answers arrive where you expect them."] },
    ],
  },
  {
    slug: "how-to-collect-leads-automatically-no-code",
    title: "From a form to a mailing list, without code",
    excerpt: "How to collect subscribers with a Boltfy form, send them a newsletter, and stay out of the spam folder.",
    updated: "2026-12-25",
    category: "How to",
    image: "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&q=80&w=800",
    body: [
      { p: "This is the whole route in Boltfy, from an empty form to a sent newsletter." },
      { h: "1. Make the form" },
      { p: "Create a form with at least an email question. In the form's settings, switch on the option that adds people to your subscribers. The form then tells visitors that they are joining a mailing list." },
      { h: "2. Decide whether to ask for confirmation" },
      { p: "With double opt-in, people get an email first and only join the list after pressing the button in it. You will collect fewer addresses, and the ones you collect belong to people who wanted this." },
      { h: "3. Put it where people are" },
      { p: "Share the link, or copy the embed code into your website. Fill in a notification address if you want an email for new responses." },
      { h: "4. Write and test" },
      { p: "Start a campaign from a template or from plain text. Use {{first_name}} for a personal greeting, look at the preview, and send yourself a test before you send to everybody." },
      { h: "5. Let people leave" },
      { p: "Every campaign ends with an unsubscribe link, and the email also carries the headers behind the unsubscribe button that mail apps show. Someone who leaves is skipped from then on, even if you import their address again." },
      { h: "What the inbox providers ask" },
      { p: "Google publishes its rules. Anyone who sends about 5,000 or more messages a day to Gmail accounts must authenticate the sending domain, offer one-click unsubscribe in marketing mail, and keep reported spam under 0.3 percent. The full list is in the [email sender guidelines](https://support.google.com/mail/answer/81126)." },
      { h: "What Boltfy does not do" },
      { p: "It does not connect to a CRM or to Slack. You can export responses and subscribers as CSV and import them elsewhere." },
    ],
  },
  {
    slug: "luxury-web-design-trends-for-saas-forms",
    title: "Making a form look right: contrast, type and space",
    excerpt: "A form can match your brand and still be easy to read. Three things to get right in the style panel.",
    updated: "2026-12-25",
    category: "Design",
    image: "https://images.unsplash.com/photo-1558655146-23ecdd3f4040?auto=format&fit=crop&q=80&w=800",
    body: [
      { p: "A form usually sits between your page and someone's patience. It should look like yours, and it should be easy to read. When those two pull in different directions, reading wins." },
      { h: "Contrast" },
      { p: "Text needs to stand out from what is behind it. The accessibility standard asks for [a contrast ratio of at least 4.5 to 1](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum.html) for normal text and 3 to 1 for large text. Pale grey on white fails, and so does white on a light yellow button. Boltfy's editor warns you when the colours you pick are hard to read together." },
      { h: "Type" },
      { p: "Use one typeface. Let size and weight show what is a title, what is a question and what is a remark." },
      { h: "Space" },
      { p: "A question and its box belong together, so keep them closer to each other than to the next question. Leave enough room between questions for a thumb." },
      { h: "Then look at it as a visitor" },
      { p: "Open the public link on your own phone, outdoors if you can. Whatever you have to squint at, change." },
    ],
  },
];

/** "25 December 2026", the same for every visitor. */
export function postDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export function readingMinutes(post: BlogPost): number {
  const text = post.body.map((b) => ("h" in b ? b.h : "p" in b ? b.p : b.list.join(" "))).join(" ");
  return Math.max(1, Math.round(text.split(/\s+/).length / 220));
}
